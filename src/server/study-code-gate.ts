import { type DBExecutor } from '@/database'
import { ActionFailure } from '@/lib/errors'
import {
    canResearcherChangeCodeFiles,
    canResearcherResubmitCode,
    canResearcherSubmitCodeForReview,
    canResearcherUploadCodeFiles,
    projectStudyState,
    type StudyState,
} from '@/lib/study-screen'
import type { JobSide } from './db/latest-job'
import { rawStudyStateForStudy } from './db/study-state-query'
import { fusionSourceOrg, fusionSourceOrgs } from './fusion/code'

type GateFailure = Record<string, string>

// Keyed 'code' so errorToString renders "Code has already been submitted...". An ActionFailure
// rather than a bare Error because a researcher whose page went stale mid-review sees this text:
// the toast and the submit notice both fall back to "An unexpected error occurred" otherwise.
export const CODE_LOCKED = { code: 'has already been submitted for review and can no longer be changed' }
const CODE_NOT_STARTED = { code: 'has not been started yet. Launch the IDE or upload a file first' }
const UPLOAD_BEFORE_APPROVAL = { files: 'can only be uploaded once the proposal is approved' }

export const studyCodeStateFor = async (
    db: DBExecutor,
    studyId: string,
    side: JobSide = {},
): Promise<StudyState | null> => {
    const raw = await rawStudyStateForStudy(studyId, db, side)
    return raw ? projectStudyState(raw) : null
}

// The handler's own executor, so a performsMutations action gates on the snapshot it is
// about to write against. The study row lock serializes co-authors for the rest of that
// transaction: the second submit waits, then reads the state the first one committed and
// stops here, before it touches the first one's files in S3.
const lockStudy = (db: DBExecutor, studyId: string) =>
    db.selectFrom('study').select('id').where('id', '=', studyId).forUpdate().execute()

type Allows = (s: StudyState) => boolean
type Failure = GateFailure | ((s: StudyState) => GateFailure)

async function requireState(db: DBExecutor, studyId: string, allows: Allows, failure: Failure, side?: JobSide) {
    const state = await studyCodeStateFor(db, studyId, side)
    if (!state) throw new ActionFailure({ study: 'was not found' })
    if (!allows(state)) throw new ActionFailure(typeof failure === 'function' ? failure(state) : failure)
}

const guard =
    (allows: Allows, failure: Failure = CODE_LOCKED) =>
    <Ctx extends { db: DBExecutor }>(getStudyId: (ctx: Ctx) => string) =>
    async (ctx: Ctx) => {
        const studyId = getStudyId(ctx)
        await lockStudy(ctx.db, studyId)
        await requireState(ctx.db, studyId, allows, failure)
        return {}
    }

// The same gate on one source of a fusion study, whose code is submitted and decided on its own job.
const sourceGuard =
    (allows: Allows, failure: Failure = CODE_LOCKED) =>
    <Ctx extends { db: DBExecutor }>(getSource: (ctx: Ctx) => { studyId: string; orgSlug: string }) =>
    async (ctx: Ctx) => {
        const { studyId, orgSlug } = getSource(ctx)
        await lockStudy(ctx.db, studyId)
        const sourceOrg = await fusionSourceOrg(ctx.db, studyId, orgSlug)
        await requireState(ctx.db, studyId, allows, failure, { sourceOrgId: sourceOrg.orgId })
        return { sourceOrg }
    }

const uploadFailure = (s: StudyState) => (s.isDraft ? UPLOAD_BEFORE_APPROVAL : CODE_LOCKED)

/** Shared by Explore example data, /code and /resubmit: the round is open to file changes. */
export const requireChangeableCodeFiles = guard(canResearcherChangeCodeFiles)

/** Uploads only: a draft explores in the IDE, but files arrive from disk only once approved. */
export const requireUploadableCodeFiles = guard(canResearcherUploadCodeFiles, uploadFailure)

export const requireChangeableSourceFiles = sourceGuard(canResearcherChangeCodeFiles)
export const requireUploadableSourceFiles = sourceGuard(canResearcherUploadCodeFiles, uploadFailure)

/** /code only: refuses a second submission on a round that already has one. */
export const requireUnsubmittedCodeRound = guard(canResearcherSubmitCodeForReview)

/** /code only: spec rows 8 and 9 let only a launch or an upload open the round, not Submit (OTTER-698). */
export const requireOpenedCodeRound = guard((s) => s.hasAnyJob, CODE_NOT_STARTED)

// The sources whose reviewers asked for changes, or whose round closed with an outputs decision.
async function resubmittableSources(db: DBExecutor, studyId: string) {
    const sources = await fusionSourceOrgs(db, studyId)
    const states = await Promise.all(
        sources.map((source) => studyCodeStateFor(db, studyId, { sourceOrgId: source.orgId })),
    )
    return sources.filter((_, index) => {
        const state = states[index]
        return state !== null && canResearcherResubmitCode(state)
    })
}

// What /resubmit may submit: the study's own code, and the sources of a fusion study that may be resubmitted.
export async function resubmittableCode(db: DBExecutor, studyId: string) {
    const state = await studyCodeStateFor(db, studyId)
    return {
        ownCode: state !== null && canResearcherResubmitCode(state),
        sources: await resubmittableSources(db, studyId),
    }
}

/** /resubmit only: a reviewer asked for changes and no resubmission has landed on that round. */
export const requireResubmittableCode =
    <Ctx extends { db: DBExecutor }>(getStudyId: (ctx: Ctx) => string) =>
    async (ctx: Ctx) => {
        const studyId = getStudyId(ctx)
        await lockStudy(ctx.db, studyId)
        const resubmittable = await resubmittableCode(ctx.db, studyId)
        if (!resubmittable.ownCode && resubmittable.sources.length === 0) throw new ActionFailure(CODE_LOCKED)
        return { resubmittable }
    }

/** Launch IDE: the workspace holds every side's files, so it opens while any of them may change. */
export const requireLaunchableIde =
    <Ctx extends { db: DBExecutor }>(getStudyId: (ctx: Ctx) => string) =>
    async (ctx: Ctx) => {
        const studyId = getStudyId(ctx)
        await lockStudy(ctx.db, studyId)
        if ((await resubmittableSources(ctx.db, studyId)).length > 0) return {}
        await requireState(ctx.db, studyId, canResearcherChangeCodeFiles, CODE_LOCKED)
        return {}
    }
