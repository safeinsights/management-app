'use server'

import { ActionFailure, isPgUniqueViolation } from '@/lib/errors'
import { isOutputsDecided, latestJob, projectStudyState } from '@/lib/study-screen'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { assertDecisionFeedback } from './decision-feedback'
import { isEncryptedArtifact, isEncryptedLogType } from '@/lib/file-type-helpers'
import {
    hasReviewableOutputs,
    OUTPUTS_FEEDBACK_FIELD_TITLE,
    OUTPUTS_FEEDBACK_MAX_CHARACTERS,
    toOutputsReviewDecision,
} from '@/lib/outputs-review'
import { hasOutputsDecision } from '@/lib/study-job-status'
import { sharedFileSchema, type SharedFile } from '@/lib/types'
import { isSessionOrgMember } from '@/lib/utils'
import type { FileType } from '@/database/types'
import {
    getLabPublicKeysForStudy,
    getUserPublicKey,
    jobAnalysisForJob,
    fetchUserFullName,
    jobRound,
    outputsDecisionVersion,
} from '@/server/db/queries'
import { markStudyOpened, markStudyUpdated } from '@/server/db/mutations'
import { isStudyReviewStale, studyReviewState } from '@/lib/study-review'
import {
    onFusionOutputsReviewed,
    onFusionRunAgain,
    onStudyResultsApproved,
    onStudyResultsRejected,
    onStudyReviewRequested,
} from '@/server/events'
import { isSupersededJob } from '@/server/db/latest-job'
import { isFusionStudy } from '@/server/db/fusion'
import {
    closeSourceJobs,
    deleteOutputsFeedbackDrafts,
    outputsReviewJobIds,
    recordFusionOutputsDecision,
} from '@/server/fusion/outputs'
import { decidingOrgFor } from '@/server/fusion/review'
import { runFusionAgain } from '@/server/fusion/run-again'
import { insertSharedFileKeys } from '@/server/results-sharing'
import { fetchFileContents } from '@/server/storage'
import { Action, z } from './action'
import {
    loadStudyJob,
    withOutputsFilesSubject,
    withOutputsReviewSubject,
    withReviewerStudyJobSubject,
    withStudyAccessSubject,
    withStudyJobSubject,
} from './study-subject'
import { requireStudyAgreement } from '@/server/study-agreement'
import { transitionJob } from '@/server/job-transitions'
import { refresh } from 'next/cache'
import { notifyStudyChanged } from '@/server/study-events'
import { isHeldBackFromOutputs } from '@/server/db/fusion-outputs'

// insertSharedFileKeys silently accepts partial sets, and recording an approval the lab cannot
// act on is worse than refusing.
function assertSharesEveryArtifact(
    jobFiles: ReadonlyArray<{ id: string; fileType: FileType }>,
    sharedFiles: SharedFile[],
): void {
    const keyed = new Set(sharedFiles.filter((file) => file.keys.length > 0).map((file) => file.studyJobFileId))

    if (!keyed.size) {
        throw new ActionFailure({
            files: 'no files could be shared with the lab. Confirm the lab has a registered security key.',
        })
    }

    const unshared = jobFiles.filter((file) => isEncryptedArtifact(file.fileType) && !keyed.has(file.id))
    if (unshared.length) {
        throw new ActionFailure({ files: 'some outputs were not prepared for sharing' })
    }
}

export const fetchLabPublicKeysAction = new Action('fetchLabPublicKeysAction')
    .params(z.object({ studyId: z.string() }))
    .middleware(withStudyAccessSubject)
    // 'review' admits the same people as 'approve', and the sources of a fusion study, who share outputs too.
    .requireAbilityTo('review', 'Study')
    .handler(async ({ params: { studyId } }) => {
        return await getLabPublicKeysForStudy(studyId)
    })

// Feedback and the files decision land together so the reviewer's rationale can never be orphaned
// from the status that acted on it (OTTER-675).
export const submitOutputsDecisionAction = new Action('submitOutputsDecisionAction', { performsMutations: true })
    .params(
        z.object({
            orgSlug: z.string(),
            // Only the job id is trusted; the study and its org are derived from it in the
            // middleware, so a caller cannot pair study A with a job in study B.
            studyJobId: z.string(),
            decision: z.enum(['share-outputs', 'share-feedback-only']),
            feedback: z.string(),
            // Empty for 'share-feedback-only': nothing is shared, so there are no keys to re-wrap.
            sharedFiles: z.array(sharedFileSchema),
            originTabId: z.string().max(64).optional(),
        }),
    )
    .middleware(withOutputsReviewSubject)
    .requireAbilityTo('review', 'Study')
    .middleware(requireStudyAgreement(({ studyId }) => studyId))
    .middleware(loadStudyJob)
    .handler(async ({ params: { orgSlug, decision, feedback, sharedFiles, originTabId }, studyJob, session, db }) => {
        const userId = session.user.id
        const studyId = studyJob.studyId
        const studyJobId = studyJob.studyJobId

        const jobStatuses = studyJob.statusChanges.map((change) => change.status)

        // UI routing decides which screen renders, but an authorized direct caller could otherwise
        // finalize an INITIATED, still-running, or long-closed job.
        if (!hasReviewableOutputs(jobStatuses)) {
            throw new ActionFailure({ study: 'has no outputs ready for a decision' })
        }

        // FILES-APPROVED/REJECTED are themselves round-opening, so the (studyJobId, reviewKind,
        // round) unique constraint cannot stop a second attempt writing a phantom decision.
        if (hasOutputsDecision(jobStatuses)) {
            throw new ActionFailure({
                study: 'another reviewer has already submitted a decision for these outputs',
            })
        }

        const json = assertDecisionFeedback(feedback, {
            fieldTitle: OUTPUTS_FEEDBACK_FIELD_TITLE,
            maxCharacters: OUTPUTS_FEEDBACK_MAX_CHARACTERS,
        })

        const shareOutputs = decision === 'share-outputs'

        if (shareOutputs) {
            assertSharesEveryArtifact(studyJob.files, sharedFiles)
        }

        // The round is counted study-wide but the unique index is per job, so two reviewers deciding
        // different jobs of one study could otherwise read the same round. Serialize on the study row.
        await db.selectFrom('study').select('id').where('id', '=', studyId).forUpdate().executeTakeFirstOrThrow()

        // Under the lock that running again takes, so a page opened before it cannot decide the failed run.
        if (await isSupersededJob(db, studyJobId)) {
            throw new ActionFailure({ study: 'has been run again since this page loaded. Refresh to see the new run.' })
        }

        const round = await outputsDecisionVersion(studyId, db)
        const submitterFullName = await fetchUserFullName(userId, db)
        const notifyReviewed = async (jobIds: string[]) => {
            for (const jobId of jobIds) {
                await notifyStudyChanged(db, {
                    studyId,
                    jobId,
                    change: 'outputs-review-submitted',
                    submittedBy: { name: submitterFullName },
                    originTabId,
                })
            }
        }

        const isFusion = await isFusionStudy(db, studyId)
        let body = json
        if (isFusion) {
            const { orgId } = await decidingOrgFor(db, { studyId, session, orgSlug })
            const { feedback: combined, isFirst } = await recordFusionOutputsDecision(db, {
                studyId,
                studyJobId,
                orgId,
                userId,
                round,
                decision: toOutputsReviewDecision(decision),
                body: json,
            })
            if (combined === null) {
                const ownJobIds = await outputsReviewJobIds(db, studyId, orgId)
                await markStudyUpdated(db, { studyId, userId, audience: 'reviewer', set: { reviewerId: userId } })
                await deleteOutputsFeedbackDrafts(db, ownJobIds)
                await onFusionOutputsReviewed({ studyId, userId, studyJobId, opensReview: isFirst }, db)
                await notifyReviewed(ownJobIds)
                refresh()
                return
            }
            body = combined
        }

        try {
            await db
                .insertInto('studyReviewComment')
                .values({
                    studyId,
                    studyJobId,
                    authorId: userId,
                    reviewKind: 'RESULTS',
                    entryType: 'DECISION',
                    decision: toOutputsReviewDecision(decision),
                    body: JSON.parse(body),
                    round,
                })
                .executeTakeFirstOrThrow()
        } catch (err) {
            // Fires when two reviewers decide the same outputs within one round; the first write
            // is already safe, so the loser gets a clean message.
            if (isPgUniqueViolation(err)) {
                throw new ActionFailure({
                    study: 'another reviewer has already submitted a decision for these outputs',
                })
            }
            throw err
        }

        if (shareOutputs) {
            // Re-wrap, not re-encrypt: ciphertext is untouched and no raw AES key is stored.
            await insertSharedFileKeys(db, studyJobId, sharedFiles)
        }

        // Re-checked under the job lock: two identical decisions can both pass hasOutputsDecision above.
        await transitionJob(db, studyJobId, shareOutputs ? 'FILES-APPROVED' : 'FILES-REJECTED', {
            actor: 'reviewer',
            userId,
            publish: false,
        })
        const reviewJobIds = isFusion ? await outputsReviewJobIds(db, studyId) : [studyJobId]
        if (isFusion) {
            await closeSourceJobs(db, { studyId, userId, status: shareOutputs ? 'FILES-APPROVED' : 'FILES-REJECTED' })
        }

        await markStudyUpdated(db, { studyId, userId, audience: 'reviewer', set: { reviewerId: userId } })

        // The editor's persist gate refuses writes to a decided job, which is what stops a
        // connected tab recreating the row.
        await deleteOutputsFeedbackDrafts(db, reviewJobIds)

        // Any JOB-ERRORED on the job, the same check that shows the reviewer the errored-outputs screen.
        const errored = jobStatuses.includes('JOB-ERRORED')
        if (shareOutputs) {
            onStudyResultsApproved({ studyId, userId, studyJobId, errored })
        } else {
            onStudyResultsRejected({ studyId, userId, studyJobId, errored })
        }

        await notifyReviewed(reviewJobIds)

        // Re-renders the decided review page in this response, so the client needs no refresh.
        refresh()
    })

// The other outcome of a failed fusion run: the same code once more, with every Data Partner's approval kept.
export const runFusionAgainAction = new Action('runFusionAgainAction', { performsMutations: true })
    .params(
        z.object({
            // The failed run the reviewer is looking at, so a repeated click cannot start a second attempt.
            studyJobId: z.string(),
            originTabId: z.string().max(64).optional(),
        }),
    )
    // The study's own job names the destination, so only its reviewers pass.
    .middleware(withReviewerStudyJobSubject)
    .requireAbilityTo('review', 'Study')
    .middleware(requireStudyAgreement(({ studyId }) => studyId))
    .handler(async ({ params: { studyJobId: failedJobId, originTabId }, studyId, session, db }) => {
        const userId = session.user.id
        const studyJobId = await runFusionAgain(db, studyId, failedJobId)
        await markStudyUpdated(db, { studyId, userId, audience: 'reviewer' })
        await onFusionRunAgain({ studyId, userId, studyJobId }, db)
        await notifyStudyChanged(db, { studyId, jobId: studyJobId, change: 'job-status', originTabId })
        refresh()
    })

// The summary and scan share one authorization and submission lookup.
export const getJobAnalysisAction = new Action('getJobAnalysisAction')
    .params(z.object({ studyJobId: z.string() }))
    .middleware(withStudyJobSubject)
    .requireAbilityTo('view', 'StudyJob')
    .handler(async ({ studyJobId }) => await jobAnalysisForJob({ studyJobId }))

export const regenerateStudyReviewAction = new Action('regenerateStudyReviewAction', { performsMutations: true })
    .params(z.object({ studyJobId: z.string() }))
    .middleware(withStudyJobSubject)
    .requireAbilityTo('view', 'StudyJob')
    .handler(async ({ params: { studyJobId }, db, afterCommit }) => {
        // Only this round's row is touched; an earlier round's rows are that round's history.
        const round = await jobRound(studyJobId, db)
        const existing = await db
            .selectFrom('studyReview')
            .select(['report', 'createdAt', 'summaryFailedAt', 'summaryStartedAt'])
            .where('studyJobId', '=', studyJobId)
            .where('round', '=', round)
            .executeTakeFirst()

        if (existing) {
            const state = studyReviewState(existing)
            if (state === 'ready') return { status: 'ready' as const }
            // A run that is still alive owns the round. Starting a second one would pay for the
            // same report twice and race it for the row (OTTER-799).
            if (state === 'pending' && !isStudyReviewStale(existing)) return { status: 'in-progress' as const }

            await db.deleteFrom('studyReview').where('studyJobId', '=', studyJobId).where('round', '=', round).execute()
        }

        afterCommit(() => onStudyReviewRequested({ studyJobId, round }))
        return { status: 'restarted' as const }
    })

export const fetchStudyJobCodeFileAction = new Action('fetchStudyJobCodeFileAction')
    .params(z.object({ studyJobId: z.string(), fileName: z.string() }))
    .middleware(withStudyJobSubject)
    .requireAbilityTo('view', 'StudyJob')
    .middleware(loadStudyJob)
    .handler(async ({ studyJob, params: { fileName } }) => {
        const file = studyJob.files.find(
            (f) => f.name === fileName && (f.fileType === 'MAIN-CODE' || f.fileType === 'SUPPLEMENTAL-CODE'),
        )
        if (!file) throw new ActionFailure({ file: `Code file "${fileName}" not found` })

        // Raw bytes, not text: code submissions can include binary files like png plots (OTTER-516)
        const blob = await fetchFileContents(file.path)
        const contents = await blob.arrayBuffer()
        return { fileName: file.name, contents }
    })

// An archive names the job it was written for, so a row pointing into another job's folder can only
// fail this job's integrity check. Early fusion reruns copied the scan log that way.
const isArchiveOfAnotherJob = (path: string, jobId: string) => {
    const owner = /\/jobs\/([^/]+)\//.exec(path)?.[1]
    return owner !== undefined && owner !== jobId
}

export const fetchEncryptedJobFilesAction = new Action('fetchEncryptedJobFilesAction')
    .params(
        z.object({
            jobId: z.string(),
            // session.orgs cannot answer this: a dual-role lab+enclave user is legitimately both
            // and was handed recipientKeys:{}, failing decrypt as "private key is not valid".
            type: z.enum(['researcher', 'reviewer']),
            // A researcher may name an earlier key, so a run shared before a key reset still opens.
            // Wraps are useless without that key's private half, and job viewers can already fetch
            // the ciphertext through the reviewer branch.
            fingerprint: z.string().min(1).max(256).optional(),
        }),
    )
    // Include submittedByOrgId so 'view StudyJob' matches lab researchers fetching their own
    // re-wrapped result files, not just enclave reviewers.
    .middleware(withOutputsFilesSubject)
    .requireAbilityTo('view', 'StudyJob')
    .middleware(loadStudyJob)

    .handler(async ({ params: { type, fingerprint: requestedFingerprint }, studyJob, session, db }) => {
        const userKey = await getUserPublicKey(session.user.id)
        // Reviewers decrypt with their registered key, so only a researcher's request may name another.
        const fingerprint = (type === 'researcher' && requestedFingerprint) || userKey?.fingerprint
        if (!fingerprint) return []

        const encryptedFiles = studyJob.files.filter(
            (file) =>
                (isEncryptedLogType(file.fileType) || file.fileType === 'ENCRYPTED-RESULT') &&
                !isArchiveOfAnotherJob(file.path, studyJob.studyJobId),
        )
        if (!encryptedFiles.length) return []

        // The lab's own access (the subject above) must not serve these to someone who is also a source.
        const memberOrgIds = Object.values(session.orgs).map((org) => org.id)
        if (
            type === 'reviewer' &&
            (await isHeldBackFromOutputs(db, { studyJobId: studyJob.studyJobId, memberOrgIds }))
        ) {
            return []
        }

        // TODO(perf): ciphertext bodies are buffered into server memory. If sizes grow, hand the
        // client a signed S3 URL to fetch and decrypt directly.
        if (type === 'reviewer') {
            // Reviewers decrypt with their own key from the zip's embedded manifest; confidentiality
            // rests entirely on the ciphertext being encrypted to the enclave, not on this parameter.
            return Promise.all(
                encryptedFiles.map(async (file) => ({
                    studyJobFileId: file.id,
                    fileType: file.fileType,
                    name: file.name,
                    encryptedBody: await (await fetchFileContents(file.path)).arrayBuffer(),
                    recipientKeys: {} as Record<string, string>,
                })),
            )
        }

        // Researcher: only artifacts this user has wrapped keys for. Rows exist solely for lab
        // recipients and only post-approval, so the set is naturally gated.
        const wrappedKeys = await db
            .selectFrom('studyJobFileRecipientKey')
            .select(['studyJobFileId', 'filePath', 'crypt'])
            .where(
                'studyJobFileId',
                'in',
                encryptedFiles.map((f) => f.id),
            )
            .where('fingerprint', '=', fingerprint)
            .execute()
        if (!wrappedKeys.length) return []

        const keysByFileId = new Map<string, Record<string, string>>()
        for (const key of wrappedKeys) {
            const map = keysByFileId.get(key.studyJobFileId) ?? {}
            map[key.filePath] = key.crypt
            keysByFileId.set(key.studyJobFileId, map)
        }

        return Promise.all(
            encryptedFiles
                .filter((file) => keysByFileId.has(file.id))
                .map(async (file) => ({
                    studyJobFileId: file.id,
                    fileType: file.fileType,
                    name: file.name,
                    encryptedBody: await (await fetchFileContents(file.path)).arrayBuffer(),
                    recipientKeys: keysByFileId.get(file.id)!,
                })),
        )
    })

// Recorded from the client, not during render: a render-time write would fire on link prefetch.
// Feedback-only counts as read once on screen; shared outputs only once decrypted (OTTER-999).
export const markOutputsDecisionViewedAction = new Action('markOutputsDecisionViewedAction', {
    performsMutations: true,
})
    .params(
        z.object({
            studyId: z.string(),
            decrypted: z.boolean().optional(),
            originTabId: z.string().max(64).optional(),
        }),
    )
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('view', 'Study')
    .handler(async ({ params: { studyId, decrypted, originTabId }, session, db, submittedByOrgId }) => {
        // Only the lab's own view counts. Silent, not a failure: reviewers reach this page too.
        if (!isSessionOrgMember(session, submittedByOrgId)) return

        const raw = await rawStudyStateForStudy(studyId, db)
        if (!raw) return
        const state = projectStudyState(raw)
        if (!isOutputsDecided(state) || state.resultsViewed) return
        // An errored run stays Code errored however it is read.
        if (state.resultsErrored) return
        if (state.resultsApproved && !decrypted) return

        const job = latestJob(raw.jobs)
        if (!job) return
        await transitionJob(db, job.id, 'RESULTS-VIEWED', { actor: 'researcher', userId: session.user.id, originTabId })
        await markStudyOpened(db, { studyId, userId: session.user.id, audience: 'researcher' })
    })
