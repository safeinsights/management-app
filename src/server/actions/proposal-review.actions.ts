'use server'

import { type DBExecutor } from '@/database'
import { ActionFailure } from '@/lib/errors'
import type { StudyStatus } from '@/database/types'
import { REVIEW_FEEDBACK_FIELD_TITLE, REVIEW_FEEDBACK_MAX_CHARACTERS } from '@/lib/proposal-review'
import { assertDecisionFeedback } from './decision-feedback'
import { toReviewDecision, type Decision } from '@/lib/review-decision'
import { fusionReviewFeedbackDocName, reviewFeedbackDocNameForVersion } from '@/lib/collaboration-documents'
import { sleep } from '@/lib/utils'
import { currentReviewVersion, latestJobForStudy, latestJobQuery, fetchUserFullName } from '@/server/db/queries'
import { markStudyOpened, markStudyUpdated, nextVersionForStudyComment } from '@/server/db/mutations'
import { purgeReviewFeedbackYjsDocBeforeAt } from '@/server/db/yjs-cleanup'
import { deferred, onStudyApproved, onStudyNeedsClarification, onStudyRejected } from '@/server/events'
import { Action, z } from './action'
import { withStudyAccessSubject } from './study-subject'
import { currentDb } from '@/server/request-context'
import { approveJobCode } from '@/server/job-code-approval'
import { notifyStudyChanged } from '@/server/study-events'
import { codeBuildRepositoryUrl } from '@/server/aws'
import { isFusionStudy } from '@/server/db/fusion'
import {
    assertFusionStillEnabled,
    decidingOrgFor,
    pinFusionParticipants,
    recordFusionProposalDecision,
    type FusionProposalOutcome,
} from '@/server/fusion/review'

type StudyForApproval = { status: StudyStatus; approvedAt: Date | null; orgId: string; containerLocation: string }

async function performStudyProposalApproval({
    db,
    study,
    studyId,
    userId,
    orgSlug,
    isFusion = false,
}: {
    db: DBExecutor
    study: StudyForApproval
    studyId: string
    userId: string
    orgSlug: string
    isFusion?: boolean
}) {
    // PENDING-REVIEW + approvedAt IS NULL blocks flipping a DRAFT into a viewable status
    // (OTTER-596), and being atomic settles the OTTER-471 concurrent-decision race.
    const claimed = await db
        .updateTable('study')
        .set({
            status: 'APPROVED',
            approvedAt: new Date(),
            rejectedAt: null,
            reviewerId: userId,
            lastUpdatedAt: new Date(),
        })
        .where('id', '=', studyId)
        .where('status', '=', 'PENDING-REVIEW')
        .where('approvedAt', 'is', null)
        .returning('id')
        .executeTakeFirst()

    if (!claimed) {
        throw new ActionFailure({ study: 'has already been decided. Refresh to see the updated status.' })
    }

    onStudyApproved({ studyId, userId })

    // A fusion study's code is submitted and approved per organization, never with the proposal.
    if (isFusion) return undefined

    const latestJob = await latestJobQuery(db, studyId).select('studyJob.id').executeTakeFirst()

    if (!latestJob) return undefined

    const job = await latestJobForStudy(studyId)
    // A job opened by an IDE launch or upload but never submitted has no code to approve.
    if (!job.statusChanges.some((change) => change.status === 'CODE-SUBMITTED')) return undefined

    await approveJobCode({ db, job, study, userId, studyId, orgSlug })
    return job.id
}

async function markStudyRejected({ db, studyId, userId }: { db: DBExecutor; studyId: string; userId: string }) {
    // Same PENDING-REVIEW gate as approval (OTTER-596); atomic for the OTTER-471 race.
    const claimed = await db
        .updateTable('study')
        .set({
            status: 'REJECTED',
            rejectedAt: new Date(),
            approvedAt: null,
            reviewerId: userId,
            lastUpdatedAt: new Date(),
        })
        .where('id', '=', studyId)
        .where('status', '=', 'PENDING-REVIEW')
        .where('approvedAt', 'is', null)
        .returning('id')
        .executeTakeFirst()

    if (!claimed) {
        throw new ActionFailure({ study: 'has already been decided. Refresh to see the updated status.' })
    }
}

async function performStudyProposalRejection({
    db,
    studyId,
    userId,
}: {
    db: DBExecutor
    studyId: string
    userId: string
}) {
    await markStudyRejected({ db, studyId, userId })
    onStudyRejected({ studyId, userId })
}

async function claimInitialProposalReviewStudy({
    db,
    studyId,
    userId,
}: {
    db: DBExecutor
    studyId: string
    userId: string
}) {
    const study = await db
        .updateTable('study')
        .set({ reviewerId: userId, lastUpdatedAt: new Date() })
        .where('id', '=', studyId)
        .where('status', '=', 'PENDING-REVIEW')
        // Excludes legacy rows left at PENDING-REVIEW by the retired code-submit status flip:
        // those are code-stage and must not be claimable for a proposal review.
        .where('approvedAt', 'is', null)
        .returning(['status', 'approvedAt', 'orgId', 'containerLocation'])
        .executeTakeFirst()

    if (!study) {
        // OTTER-471 race-loser. User-facing wording: surfaces via errorToString to a toast.
        throw new ActionFailure({
            study: 'has already been decided. Refresh to see the updated status.',
        })
    }

    return study
}

async function insertReviewerProposalComment({
    db,
    studyId,
    userId,
    decision,
    body,
}: {
    db: DBExecutor
    studyId: string
    userId: string
    decision: Decision
    body: string
}) {
    await db
        .insertInto('studyProposalComment')
        .values({
            studyId,
            authorId: userId,
            authorRole: 'REVIEWER',
            entryType: 'REVIEWER-FEEDBACK',
            decision: toReviewDecision(decision),
            body: JSON.parse(body),
            version: nextVersionForStudyComment({ studyId, increment: false }),
        })
        .executeTakeFirstOrThrow()
}

// A debounced Hocuspocus persist can commit after the in-tx delete; re-delete rows older than the
// submit timestamp, so a fast clarification -> reopen cycle inside 5s survives.
const purgeReviewFeedbackYjsDocAfterSubmit = deferred(
    async (args: { studyId: string; docName: string; beforeAt: Date }) => {
        await sleep({ 5: 'seconds' })
        await purgeReviewFeedbackYjsDocBeforeAt(currentDb(), args)
    },
)

const OUTCOME_OF_DECISION = {
    approve: 'approved',
    reject: 'rejected',
    'needs-clarification': 'changes-requested',
} as const satisfies Record<Decision, FusionProposalOutcome>

export const submitProposalReviewAction = new Action('submitProposalReviewAction', { performsMutations: true })
    .params(
        z.object({
            studyId: z.string(),
            orgSlug: z.string(),
            feedback: z.string(),
            decision: z.enum(['approve', 'needs-clarification', 'reject']),
            // Revalidated server-side so a stale tab cannot write into the wrong round.
            reviewVersion: z.number().int().positive(),
            originTabId: z.string().max(64).optional(),
        }),
    )
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('review', 'Study')
    .handler(async ({ params: { studyId, orgSlug, feedback, decision, reviewVersion, originTabId }, session, db }) => {
        const userId = session.user.id
        const json = assertDecisionFeedback(feedback, {
            fieldTitle: REVIEW_FEEDBACK_FIELD_TITLE,
            maxCharacters: REVIEW_FEEDBACK_MAX_CHARACTERS,
        })

        const expectedVersion = await currentReviewVersion(studyId)
        if (reviewVersion !== expectedVersion) {
            throw new ActionFailure({
                review: `stale review round ${reviewVersion} (current ${expectedVersion})`,
            })
        }

        const submittedAt = new Date()
        // The claim also takes the study row lock, which orders the decisions of a fusion study.
        const claimedStudy = await claimInitialProposalReviewStudy({ db, studyId, userId })
        const isFusion = await isFusionStudy(db, studyId)
        const decidingOrg = isFusion ? await decidingOrgFor(db, { studyId, session, orgSlug }) : null
        // An ordinary study has one deciding organization, so its decision is the outcome.
        const outcome: FusionProposalOutcome = decidingOrg
            ? await recordFusionProposalDecision(db, {
                  studyId,
                  orgId: decidingOrg.orgId,
                  userId,
                  round: reviewVersion,
                  decision: toReviewDecision(decision),
                  body: json,
              })
            : OUTCOME_OF_DECISION[decision]
        await insertReviewerProposalComment({ db, studyId, userId, decision, body: json })

        const submitterFullName = await fetchUserFullName(userId, db)

        // The next round starts fresh from its own -v{N+1} name. Each organization of a fusion
        // study drafts in a document of its own.
        const feedbackDocName = decidingOrg
            ? fusionReviewFeedbackDocName(studyId, reviewVersion, decidingOrg.orgId)
            : reviewFeedbackDocNameForVersion(studyId, reviewVersion)
        await db.deleteFrom('yjsDocument').where('name', '=', feedbackDocName).execute()

        // The approval moves the job too, so other tabs refresh its data along with the study's.
        let approvedJobId: string | undefined
        if (outcome === 'approved') {
            if (isFusion) await assertFusionStillEnabled(db, studyId)
            approvedJobId = await performStudyProposalApproval({
                db,
                study: claimedStudy,
                studyId,
                userId,
                orgSlug,
                isFusion,
            })
            if (isFusion) {
                await pinFusionParticipants(db, {
                    studyId,
                    containerLocationFor: (slug) => codeBuildRepositoryUrl({ studyId, orgSlug: slug }),
                })
            }
            await markStudyOpened(db, { studyId, userId, audience: 'reviewer', seenAt: new Date() })
        } else if (outcome === 'rejected') {
            await performStudyProposalRejection({ db, studyId, userId })
            await markStudyOpened(db, { studyId, userId, audience: 'reviewer', seenAt: new Date() })
        } else if (outcome === 'waiting') {
            // The study stays in review until every other Data Partner has approved it.
            await markStudyOpened(db, { studyId, userId, audience: 'reviewer', seenAt: new Date() })
        } else {
            await markStudyUpdated(db, {
                studyId,
                userId,
                audience: 'reviewer',
                set: { status: 'CHANGE-REQUESTED', reviewerId: userId, approvedAt: null, rejectedAt: null },
            })
            onStudyNeedsClarification({ studyId, userId })
        }

        await notifyStudyChanged(db, {
            studyId,
            change: 'proposal-review-submitted',
            jobId: approvedJobId,
            submittedBy: { name: submitterFullName },
            originTabId,
        })

        purgeReviewFeedbackYjsDocAfterSubmit({ studyId, docName: feedbackDocName, beforeAt: submittedAt })
    })
