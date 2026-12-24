'use server'

import { ActionFailure, isPgUniqueViolation, throwNotFound } from '@/lib/errors'
import { REVIEW_FEEDBACK_FIELD_TITLE, REVIEW_FEEDBACK_MAX_CHARACTERS } from '@/lib/proposal-review'
import { assertDecisionFeedback } from './decision-feedback'
import { toReviewDecision } from '@/lib/review-decision'
import { codeReviewFeedbackDocName } from '@/lib/collaboration-documents'
import { isCodeUnderReviewStatus, latestCodeChangeIsSubmission } from '@/lib/study-job-status'
import { MAX_SAVE_INTERVAL_MS } from '../../../services/editor/constants'
import { sleep } from '@/lib/utils'
import { latestJobForStudyOrNull, fetchUserFullName } from '@/server/db/queries'
import { lockJobState } from '@/database/job-status-writer'
import { markStudyUpdated } from '@/server/db/mutations'
import { purgeCodeReviewFeedbackYjsDoc } from '@/server/db/yjs-cleanup'
import { deferred, onStudyCodeApproved, onStudyCodeChangesRequested } from '@/server/events'
import { Action, z } from './action'
import { participatingOrgIdsOf } from '@/server/db/fusion'
import { decidingOrgFor } from '@/server/fusion/review'
import { requireStudyAgreement } from '@/server/study-agreement'
import { currentDb } from '@/server/request-context'
import { approveJobCode } from '@/server/job-code-approval'
import { transitionJob } from '@/server/job-transitions'
import { notifyStudyChanged } from '@/server/study-events'

// The delay must outlast Hocuspocus MAX_SAVE_INTERVAL_MS so the sweep runs after the worst-case
// debounced store and disconnect-flush. Job-keyed names are never reused, so the delete is unconditional.
const CODE_REVIEW_PURGE_DELAY_MS = MAX_SAVE_INTERVAL_MS + 5_000
const purgeCodeReviewFeedbackYjsDocAfterSubmit = deferred(async (args: { jobId: string }) => {
    await sleep({ [CODE_REVIEW_PURGE_DELAY_MS]: 'ms' })
    await purgeCodeReviewFeedbackYjsDoc(currentDb(), args)
})

async function claimInitialCodeReviewJob({ studyId, sourceOrgId }: { studyId: string; sourceOrgId: string | null }) {
    // study.status stays APPROVED while code is (re)submitted, so job status is the only correct
    // gate. Counting submissions vs decisions keeps it immune to createdAt/v7-id tie ordering.
    const job = await latestJobForStudyOrNull(studyId, { sourceOrgId })
    if (!job || !job.statusChanges.some((c) => isCodeUnderReviewStatus(c.status))) {
        throw new ActionFailure({ study: 'has no code submission to review.' })
    }
    if (!latestCodeChangeIsSubmission(job.statusChanges)) {
        throw new ActionFailure({
            study: 'has already been decided. Refresh to see the updated status.',
        })
    }
    return job
}

const codeReviewCriteriaSchema = z.object({
    proposalAlignment: z.enum(['yes', 'no', 'not-sure']),
    agreementCompliance: z.enum(['yes', 'no', 'not-sure']),
    privacyProtection: z.enum(['yes', 'no', 'not-sure']),
})

export const submitCodeReviewDecisionAction = new Action('submitCodeReviewDecisionAction', { performsMutations: true })
    .params(
        z.object({
            studyId: z.uuid(),
            orgSlug: z.string(),
            feedback: z.string(),
            decision: z.enum(['approve', 'needs-clarification']),
            criteria: codeReviewCriteriaSchema,
            originTabId: z.string().max(64).optional(),
        }),
    )
    .middleware(async ({ params: { studyId }, db }) => {
        const study = await db
            .selectFrom('study')
            .select(['orgId', 'status', 'approvedAt', 'containerLocation', 'isFusion'])
            .select((eb) => participatingOrgIdsOf(eb.ref('study.id')).as('participatingOrgIds'))
            .where('id', '=', studyId)
            .executeTakeFirstOrThrow(throwNotFound('study'))
        return { study, orgId: study.orgId, participatingOrgIds: study.participatingOrgIds }
    })
    .requireAbilityTo('review', 'Study')
    .middleware(requireStudyAgreement(({ params }) => params.studyId))
    .handler(async ({ params, study, session, db }) => {
        const { studyId, orgSlug, feedback, decision, criteria, originTabId } = params
        const userId = session.user.id

        const json = assertDecisionFeedback(feedback, {
            fieldTitle: REVIEW_FEEDBACK_FIELD_TITLE,
            maxCharacters: REVIEW_FEEDBACK_MAX_CHARACTERS,
        })

        // Each Data Partner of a fusion study reviews its own code, and only as a member.
        const side = study.isFusion ? await decidingOrgFor(db, { studyId, session, orgSlug }) : null
        const sourceOrgId = side?.role === 'source' ? side.orgId : null
        const claimedJob = await claimInitialCodeReviewJob({ studyId, sourceOrgId })

        // The round of the code under review, so each round gets its own row under the
        // (studyJobId, reviewKind, round) unique index (OTTER-316/638).
        const { round } = await lockJobState(db, claimedJob.id)

        try {
            await db
                .insertInto('studyReviewComment')
                .values({
                    studyId,
                    studyJobId: claimedJob.id,
                    authorId: userId,
                    reviewKind: 'CODE',
                    entryType: 'DECISION',
                    decision: toReviewDecision(decision),
                    body: JSON.parse(json),
                    criteria,
                    round,
                })
                .executeTakeFirstOrThrow()
        } catch (err) {
            // Fires when two reviewers race through claimInitialCodeReviewJob in the same round.
            if (isPgUniqueViolation(err)) {
                throw new ActionFailure({
                    study: 'another reviewer has already submitted a decision for this study code',
                })
            }
            throw err
        }

        const submitterFullName = await fetchUserFullName(userId, db)

        await db.deleteFrom('yjsDocument').where('name', '=', codeReviewFeedbackDocName(claimedJob.id)).execute()

        if (decision === 'approve') {
            await approveJobCode({ db, job: claimedJob, study, userId, studyId, orgSlug })
            await markStudyUpdated(db, { studyId, userId, audience: 'reviewer', set: { reviewerId: userId } })
            onStudyCodeApproved({ studyId, userId, studyJobId: claimedJob.id })
        } else {
            await transitionJob(db, claimedJob.id, 'CODE-CHANGES-REQUESTED', {
                actor: 'reviewer',
                userId,
                publish: false,
            })
            await markStudyUpdated(db, { studyId, userId, audience: 'reviewer', set: { reviewerId: userId } })
            onStudyCodeChangesRequested({ studyId, userId, studyJobId: claimedJob.id })
        }

        await notifyStudyChanged(db, {
            studyId,
            jobId: claimedJob.id,
            change: 'code-review-submitted',
            submittedBy: { name: submitterFullName },
            originTabId,
        })

        purgeCodeReviewFeedbackYjsDocAfterSubmit({ jobId: claimedJob.id })
    })
