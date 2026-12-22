'use server'

import { fusionSourceFilesId, listStudyFiles, readStudyFileStream } from '@/server/workspace-files'
import { CODE_RESUBMISSION_NOTE_PREFIX } from '@/lib/collaboration-documents'
import { isPgUniqueViolation } from '@/lib/errors'
import { pathForStudyJobCodeFile } from '@/lib/paths'
import { Routes } from '@/lib/routes'
import { sanitizeFileName } from '@/lib/utils'
import { Action, ActionFailure, z } from '@/server/actions/action'
import { withStudySubject } from '@/server/actions/study-subject'
import { storeS3File } from '@/server/aws'
import { markStudyOpened, markStudyUpdated } from '@/server/db/mutations'
import { fetchUserFullName, jobRound } from '@/server/db/queries'
import { onStudyCodeSubmitted, onStudyProposalSubmitted, onStudyReviewRequested } from '@/server/events'
import { revalidatePath } from 'next/cache'
import { resubmissionNoteToLexicalJson, resubmissionNoteParam } from '@/schema/resubmission-note'
import { requireStudyAgreement } from '@/server/study-agreement'
import { waitForIdePush } from '@/server/microvm/await-ide-push'
import {
    CODE_LOCKED,
    requireOpenedCodeRound,
    requireResubmittableCode,
    requireUnsubmittedCodeRound,
} from '@/server/study-code-gate'
import { isFusionStudy } from '@/server/db/fusion'
import { ensureFusionRoundJobs, ensureSourceRoundJob, requireEverySideOfDecidedRound } from '@/server/fusion/code'
import { FUSION_MAX_SOURCES } from '@/schema/study-request'
import {
    attachCodeToJob,
    attachCodeToRoundJob,
    markCodeSubmitted,
    sweepDiscardedScanLogs,
    triggerCodeScan,
} from '@/server/study-submission'
import { notifyStudyChanged } from '@/server/study-events'
import { requireRunnableMainFile } from '@/server/job-code-approval'
import type { DBExecutor } from '@/database'

const notifyCodeSubmitted = async (
    db: DBExecutor,
    {
        studyId,
        studyJobId,
        userId,
        originTabId,
    }: { studyId: string; studyJobId: string; userId: string; originTabId?: string },
) =>
    notifyStudyChanged(db, {
        studyId,
        jobId: studyJobId,
        change: 'code-submitted',
        submittedBy: { name: await fetchUserFullName(userId, db) },
        originTabId,
    })

type SubmittedCode = {
    orgSlug: string
    studyId: string
    mainFileName: string
    // A fusion source organization's side: its own job and its own files.
    sourceJob?: { id: string; created: boolean }
}

type SubmittedJob = { studyJobId: string; round: number }

async function attachSubmittedCode(db: DBExecutor, { orgSlug, studyId, mainFileName, sourceJob }: SubmittedCode) {
    const filesId = sourceJob ? fusionSourceFilesId(studyId, orgSlug) : studyId
    // Read under the study lock, after the IDE push, so files the IDE just created or deleted count.
    const codeFileNames = (await listStudyFiles(filesId)).map((file) => file.name)
    if (codeFileNames.length === 0) throw new ActionFailure('No files provided')
    const sanitizedMainFileName = sanitizeFileName(mainFileName)
    if (!codeFileNames.includes(sanitizedMainFileName)) throw new ActionFailure('Main file not in file list')
    await requireRunnableMainFile(db, studyId, sanitizedMainFileName, sourceJob ? orgSlug : undefined)

    const supplementalFileNames = codeFileNames.filter((f) => f !== sanitizedMainFileName)
    const { studyJobId, discardedScanLogPaths } = sourceJob
        ? await attachCodeToJob(db, sourceJob, {
              studyId,
              orgSlug,
              mainCodeFileName: sanitizedMainFileName,
              codeFileNames: supplementalFileNames,
          })
        : await attachCodeToRoundJob(db, studyId, orgSlug, sanitizedMainFileName, supplementalFileNames)
    sweepDiscardedScanLogs(discardedScanLogPaths)

    // Runs inside the Action transaction, so a later rollback can leave orphaned S3 objects.
    for (const fileName of codeFileNames) {
        const s3Path = pathForStudyJobCodeFile({ orgSlug, studyId, studyJobId }, fileName)
        await storeS3File({ orgSlug, studyId }, await readStudyFileStream(filesId, fileName), s3Path)
    }

    return studyJobId
}

const fusionSourceCodeParam = z.object({
    orgSlug: z.string(),
    mainFileName: z.string(),
})

type FusionSourceCode = z.infer<typeof fusionSourceCodeParam>

// A fusion study's code goes to review for every side at once, so each source organization's job is
// submitted in the same transaction as the study's own. Does nothing for an ordinary study.
async function submitFusionSourceCode(
    db: DBExecutor,
    { studyId, userId, sources }: { studyId: string; userId: string; sources: FusionSourceCode[] },
) {
    if (!(await isFusionStudy(db, studyId))) {
        if (sources.length > 0) throw new ActionFailure({ study: 'is not a fusion study' })
        return []
    }
    const sides = (await ensureFusionRoundJobs(db, studyId)).sources
    const unknown = sources.find((source) => !sides.some((side) => side.slug === source.orgSlug))
    if (unknown) throw new ActionFailure({ organization: 'is not a source of this study' })

    const submitted: SubmittedJob[] = []
    for (const side of sides) {
        const code = sources.find((source) => source.orgSlug === side.slug)
        if (!code) throw new ActionFailure({ code: `is missing for ${side.name}` })
        const studyJobId = await attachSubmittedCode(db, {
            orgSlug: side.slug,
            studyId,
            mainFileName: code.mainFileName,
            sourceJob: side.job,
        })
        await markCodeSubmitted(db, { studyJobId, userId })
        submitted.push({ studyJobId, round: await jobRound(studyJobId, db) })
    }
    return submitted
}

export const submitStudyCodeAction = new Action('submitStudyCodeAction', { performsMutations: true })
    .params(
        z.object({
            studyId: z.uuid(),
            mainFileName: z.string(),
            // One entry per source organization of a fusion study; absent for an ordinary study.
            fusionSources: z.array(fusionSourceCodeParam).max(FUSION_MAX_SOURCES).optional(),
            originTabId: z.string().max(64).optional(),
        }),
    )
    .middleware(withStudySubject)
    .requireAbilityTo('create', 'StudyJob')
    .middleware(requireStudyAgreement(({ params }) => params.studyId))
    .middleware(waitForIdePush(({ params }) => params.studyId))
    // The confirmation modal promises no changes after submitting, so the round's one submission is
    // enforced here rather than left to markCodeSubmitted, which swallowed a second one (OTTER-693).
    // A resubmission goes through resubmitStudyCodeAction, which requires a resubmission note.
    .middleware(requireUnsubmittedCodeRound(({ params }) => params.studyId))
    .middleware(requireOpenedCodeRound(({ params }) => params.studyId))
    .handler(async ({ orgSlug, params, session, db, status, afterCommit, ideChangesMayBeMissing }) => {
        const { studyId, mainFileName, fusionSources, originTabId } = params
        const userId = session.user.id
        const studyJobId = await attachSubmittedCode(db, { orgSlug, studyId, mainFileName })

        await markCodeSubmitted(db, { studyJobId, userId })
        const round = await jobRound(studyJobId, db)
        const sourceJobs = await submitFusionSourceCode(db, { studyId, userId, sources: fusionSources ?? [] })

        await markStudyUpdated(db, { studyId, userId, audience: 'researcher' })
        await notifyCodeSubmitted(db, { studyId, studyJobId, userId, originTabId })

        if (status === 'APPROVED') {
            onStudyCodeSubmitted({ userId, studyId, studyJobId, isResubmission: false })
        } else {
            onStudyProposalSubmitted({ userId, studyId, isResubmission: status === 'CHANGE-REQUESTED' })
        }

        afterCommit(() => onStudyReviewRequested({ studyJobId, round }))

        revalidatePath(Routes.dashboard)
        revalidatePath(Routes.studyReview({ orgSlug, studyId }))

        await triggerCodeScan(studyJobId, round)
        for (const sourceJob of sourceJobs) await triggerCodeScan(sourceJob.studyJobId, sourceJob.round)

        return { studyJobId, ideChangesMayBeMissing }
    })

// Seeds the shared note document and backs single-user mode (OTTER-1147).
export const saveCodeResubmissionNoteDraftAction = new Action('saveCodeResubmissionNoteDraftAction', {
    performsMutations: true,
})
    // Serialized Lexical JSON, sized like the proposal note's draft for the same reason (OTTER-658).
    .params(z.object({ studyId: z.uuid(), note: z.string().max(100_000) }))
    .middleware(withStudySubject)
    .requireAbilityTo('update', 'Study')
    // study.status stays APPROVED during code resubmission; the decision lives on the job, so
    // eligibility comes from the same projected state the resubmit page renders from.
    .middleware(requireResubmittableCode(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId, note }, session }) => {
        const userLabOrgIds = Object.values(session.orgs)
            .filter((org) => org.type === 'lab')
            .map((org) => org.id)

        // The 0-row check turns a cross-lab attempt into a hard failure instead of letting the
        // client's autosave indicator report "saved" when nothing persisted.
        const editedAt = new Date()
        const saved = await db
            .updateTable('study')
            .set({ codeResubmissionNoteDraft: note, labEditedAt: editedAt })
            .where('id', '=', studyId)
            .where('submittedByOrgId', 'in', userLabOrgIds.length > 0 ? userLabOrgIds : [''])
            .returning(['id'])
            .executeTakeFirst()

        if (!saved) {
            throw new ActionFailure({ submission: 'Study is not editable or you do not have access' })
        }
        await markStudyOpened(db, { studyId, userId: session.user.id, audience: 'researcher', seenAt: editedAt })

        return { studyId, savedAt: new Date().toISOString() }
    })

// One row per round (OTTER-802); the key on (job, kind, round, entry type) is the backstop behind the
// study-row lock the resubmit gate takes.
async function insertResubmissionNote(
    db: DBExecutor,
    { studyId, studyJobId, userId, round, note }: SubmittedJob & { studyId: string; userId: string; note: string },
) {
    try {
        await db
            .insertInto('studyReviewComment')
            .values({
                studyId,
                studyJobId,
                authorId: userId,
                reviewKind: 'CODE',
                entryType: 'RESUBMISSION-NOTE',
                body: JSON.parse(resubmissionNoteToLexicalJson(note)),
                round,
            })
            .execute()
    } catch (err) {
        if (isPgUniqueViolation(err)) {
            throw new ActionFailure({ submission: 'This code has already been resubmitted' })
        }
        throw err
    }
}

// Each side of a fusion study is decided on its own, so a resubmission carries only the sides that
// asked for changes; the others keep the code their reviewers have or have approved.
export const resubmitStudyCodeAction = new Action('resubmitStudyCodeAction', { performsMutations: true })
    .params(
        z.object({
            studyId: z.uuid(),
            // Absent when only sources of a fusion study asked for changes.
            mainFileName: z.string().optional(),
            fusionSources: z.array(fusionSourceCodeParam).max(FUSION_MAX_SOURCES).optional(),
            resubmissionNote: resubmissionNoteParam,
            originTabId: z.string().max(64).optional(),
        }),
    )
    .middleware(withStudySubject)
    .requireAbilityTo('create', 'StudyJob')
    .middleware(requireStudyAgreement(({ params }) => params.studyId))
    .middleware(waitForIdePush(({ params }) => params.studyId))
    // Also locks the study row, so a co-author's concurrent resubmit of the same round stops here
    // instead of replacing the first one's files in S3.
    .middleware(requireResubmittableCode(({ params }) => params.studyId))
    .handler(async ({ orgSlug, params, session, db, resubmittable, afterCommit, ideChangesMayBeMissing }) => {
        const { studyId, mainFileName, fusionSources, resubmissionNote, originTabId } = params
        const userId = session.user.id

        await requireEverySideOfDecidedRound(db, studyId, {
            ownCode: mainFileName !== undefined,
            sourceSlugs: (fusionSources ?? []).map((source) => source.orgSlug),
        })

        const code: SubmittedCode[] = []
        if (mainFileName !== undefined) {
            if (!resubmittable.ownCode) throw new ActionFailure(CODE_LOCKED)
            code.push({ orgSlug, studyId, mainFileName })
        }
        for (const source of fusionSources ?? []) {
            const side = resubmittable.sources.find(({ slug }) => slug === source.orgSlug)
            if (!side) throw new ActionFailure({ organization: 'has not asked for changes to its code' })
            code.push({ ...source, studyId, sourceJob: await ensureSourceRoundJob(db, studyId, side.orgId) })
        }
        if (code.length === 0) throw new ActionFailure('No files provided')

        const submitted: SubmittedJob[] = []
        for (const side of code) {
            const studyJobId = await attachSubmittedCode(db, side)
            await markCodeSubmitted(db, { studyJobId, userId })
            // The note and the reviewer's decision share this round, so the feedback panel labels them
            // with the same version (OTTER-638).
            const round = await jobRound(studyJobId, db)
            await insertResubmissionNote(db, { studyId, studyJobId, userId, round, note: resubmissionNote })
            submitted.push({ studyJobId, round })
        }

        const [{ studyJobId, round }] = submitted
        await markStudyUpdated(db, {
            studyId,
            userId,
            audience: 'researcher',
            set: { codeResubmissionNoteDraft: null },
        })
        // A later round must open a fresh note, not this round's CRDT (OTTER-1147).
        await db
            .deleteFrom('yjsDocument')
            .where('studyId', '=', studyId)
            .where('name', 'like', `${CODE_RESUBMISSION_NOTE_PREFIX}${studyId}-%`)
            .execute()
        await notifyCodeSubmitted(db, { studyId, studyJobId, userId, originTabId })

        onStudyCodeSubmitted({ userId, studyId, studyJobId, isResubmission: true })
        // Only the study's own code gets a generated review, as on the first submission.
        if (mainFileName !== undefined) afterCommit(() => onStudyReviewRequested({ studyJobId, round }))

        revalidatePath(Routes.dashboard)
        revalidatePath(Routes.studyReview({ orgSlug, studyId }))

        for (const job of submitted) await triggerCodeScan(job.studyJobId, job.round)

        return { studyJobId, studyJobIds: submitted.map((job) => job.studyJobId), ideChangesMayBeMissing }
    })
