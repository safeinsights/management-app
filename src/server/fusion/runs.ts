import { randomBytes, randomUUID } from 'node:crypto'
import type { DBExecutor } from '@/database'
import type { FusionLegRunStatus } from '@/database/types'
import { UUID_RE } from '@/lib/collaboration-documents'
import { ActionFailure } from '@/lib/errors'
import type { JobFailureReason } from '@/lib/job-error-details'
import { findTransition, type JobStatus } from '@/lib/job-status-rules'
import logger from '@/lib/logger'
import { triggerBuildImageForJob } from '@/server/aws'
import { getConfigValue, SIMULATE_CODE_BUILD } from '@/server/config'
import { insertStatusReport, latestKeyRow, lockRun, type PartyRun } from '@/server/db/fusion'
import { latestJobQuery } from '@/server/db/latest-job'
import { onJobErrored } from '@/server/events'
import { prepareJobBuild } from '@/server/job-build'
import { transitionJob } from '@/server/job-transitions'
import { currentDb, localStorageContext, withTransaction } from '@/server/request-context'
import type { StatusReport, TerminalCode } from './schemas'

const UNSETTLED_RUN_STATUSES: FusionLegRunStatus[] = ['PENDING', 'READY', 'LAUNCHING', 'RUNNING']

const DEFAULT_LAUNCH_WINDOW_S = 900

// The same lock the job writer takes first, so nothing here can deadlock with a status report.
export const lockStudy = (trx: DBExecutor, studyId: string) =>
    trx.selectFrom('study').select('id').where('id', '=', studyId).forUpdate().execute()

export const unsettledRuns = (db: DBExecutor, studyId: string) =>
    db
        .selectFrom('fusionLegRun')
        .innerJoin('fusionLeg', 'fusionLeg.id', 'fusionLegRun.legId')
        .innerJoin('studyJob as sourceJob', 'sourceJob.id', 'fusionLegRun.sourceJobId')
        .innerJoin('studyJob as destinationJob', 'destinationJob.id', 'fusionLegRun.destinationJobId')
        .select([
            'fusionLegRun.id',
            'fusionLegRun.status',
            'fusionLegRun.launchDeadlineAt',
            'fusionLegRun.sourceJobId',
            'fusionLegRun.destinationJobId',
            'sourceJob.currentStatus as sourceStatus',
            'destinationJob.currentStatus as destinationStatus',
        ])
        .where('fusionLeg.studyId', '=', studyId)
        .where('fusionLegRun.status', 'in', UNSETTLED_RUN_STATUSES)
        .orderBy('fusionLegRun.id')
        .execute()

type UnsettledRun = Awaited<ReturnType<typeof unsettledRuns>>[number]

const statusesOf = (run: UnsettledRun) => [run.sourceStatus, run.destinationStatus]

const PROGRESS: readonly JobStatus[] = [
    'CODE-APPROVED',
    'JOB-PACKAGING',
    'JOB-READY',
    'JOB-PROVISIONING',
    'JOB-RUNNING',
    'RUN-COMPLETE',
]

const reached = (status: JobStatus, stage: JobStatus) => PROGRESS.indexOf(status) >= PROGRESS.indexOf(stage)

export const fusionMayMove = (from: JobStatus, to: JobStatus) => {
    const transition = findTransition(from, to)
    return transition?.effect === 'move' && transition.actors.includes('fusion')
}

// One leg failing ends the whole attempt: every leg shares the destination's job, and no side's
// code can finish without the others.
async function failRuns(trx: DBExecutor, studyId: string, runs: UnsettledRun[], failureCode: JobFailureReason) {
    await trx
        .updateTable('fusionLegRun')
        .set({ status: 'FAILED', failureCode, settledAt: new Date() })
        .where(
            'id',
            'in',
            runs.map((run) => run.id),
        )
        .execute()

    const jobs = new Map(
        runs.flatMap((run) => [
            [run.sourceJobId, run.sourceStatus] as const,
            [run.destinationJobId, run.destinationStatus] as const,
        ]),
    )
    for (const [jobId, status] of jobs) {
        if (!fusionMayMove(status, 'JOB-ERRORED')) continue
        await transitionJob(trx, jobId, 'JOB-ERRORED', { actor: 'fusion', message: failureCode })
    }
    logger.info('fusion.run_failed', { studyId, failureCode })

    // A job that reported its own error has already sent this email.
    if (![...jobs.values()].includes('JOB-ERRORED')) await onJobErrored({ studyId })
}

// Marks a source job that the app completed because the destination finished, not the source's enclave.
export const DESTINATION_COMPLETE_MESSAGE = 'FUSION-DESTINATION-COMPLETE'

// The destination holds the results, so once it is done its sources are too.
async function completeRun(trx: DBExecutor, studyId: string, run: UnsettledRun) {
    await trx
        .updateTable('fusionLegRun')
        .set({ status: 'COMPLETE', settledAt: new Date() })
        .where('id', '=', run.id)
        .execute()
    if (fusionMayMove(run.sourceStatus, 'RUN-COMPLETE')) {
        await transitionJob(trx, run.sourceJobId, 'RUN-COMPLETE', {
            actor: 'fusion',
            message: DESTINATION_COMPLETE_MESSAGE,
        })
    }
    logger.info('fusion.run_completed', { studyId, legRunId: run.id })
}

function nextRunStatus(run: UnsettledRun, isEverySideBuilt: boolean): FusionLegRunStatus {
    if (run.status === 'RUNNING') return 'RUNNING'
    if (run.status === 'PENDING' && !isEverySideBuilt) return 'PENDING'
    if (statusesOf(run).every((status) => reached(status, 'JOB-RUNNING'))) return 'RUNNING'
    if (statusesOf(run).some((status) => reached(status, 'JOB-PROVISIONING'))) return 'LAUNCHING'
    return run.status === 'LAUNCHING' ? 'LAUNCHING' : 'READY'
}

async function launchWindow() {
    const configured = Number(await getConfigValue('FUSION_LAUNCH_WINDOW_S', false))
    const seconds = configured > 0 ? configured : DEFAULT_LAUNCH_WINDOW_S
    const startedAt = new Date()
    return { launchWindowStartedAt: startedAt, launchDeadlineAt: new Date(startedAt.getTime() + seconds * 1000) }
}

async function advanceRun(trx: DBExecutor, run: UnsettledRun, status: FusionLegRunStatus) {
    if (status === run.status) return
    await trx
        .updateTable('fusionLegRun')
        .set({ status, ...(status === 'LAUNCHING' ? await launchWindow() : {}) })
        .where('id', '=', run.id)
        .execute()
}

const isExpired = (run: UnsettledRun) =>
    run.status === 'LAUNCHING' && run.launchDeadlineAt !== null && run.launchDeadlineAt < new Date()

// Brings a study's runs up to date with its jobs. Reads where the jobs are now instead of reacting to
// one report, so a repeated or late report gives the same answer. Does nothing for an ordinary study.
export const syncFusionRuns = (db: DBExecutor, studyId: string): Promise<void> =>
    withTransaction(db, async (trx) => {
        await lockStudy(trx, studyId)
        const runs = await unsettledRuns(trx, studyId)
        if (runs.length === 0) return

        if (runs.flatMap(statusesOf).includes('JOB-ERRORED')) {
            return failRuns(trx, studyId, runs, 'FUSION-PEER-ERRORED')
        }
        if (runs.every((run) => run.destinationStatus === 'RUN-COMPLETE')) {
            for (const run of runs) await completeRun(trx, studyId, run)
            return
        }
        if (runs.some(isExpired)) return failRuns(trx, studyId, runs, 'FUSION-LAUNCH-WINDOW-EXPIRED')

        // Every leg becomes ready at once, or a source could use up its launch window while the
        // destination still waits for another source's image.
        const isEverySideBuilt = runs.flatMap(statusesOf).every((status) => reached(status, 'JOB-READY'))
        for (const run of runs) await advanceRun(trx, run, nextRunStatus(run, isEverySideBuilt))
    })

// There is no scheduler for the launch window: each request that touches a run settles it first.
async function settleExpiredRuns(db: DBExecutor, scope: { legId: string } | { orgId: string }) {
    const expired = await db
        .selectFrom('fusionLegRun')
        .innerJoin('fusionLeg', 'fusionLeg.id', 'fusionLegRun.legId')
        .select('fusionLeg.studyId')
        .distinct()
        .where('fusionLegRun.status', '=', 'LAUNCHING')
        .where('fusionLegRun.launchDeadlineAt', '<', new Date())
        .where((eb) =>
            'legId' in scope
                ? eb('fusionLeg.id', '=', scope.legId)
                : eb.or([
                      eb('fusionLeg.sourceOrgId', '=', scope.orgId),
                      eb('fusionLeg.destinationOrgId', '=', scope.orgId),
                  ]),
        )
        .execute()
    for (const { studyId } of expired) await syncFusionRuns(db, studyId)
}

export const settleFusionRuns = async (db: DBExecutor, legId: string) => {
    if (UUID_RE.test(legId)) await settleExpiredRuns(db, { legId })
}

export const settleFusionRunsOfOrg = (db: DBExecutor, orgId: string) => settleExpiredRuns(db, { orgId })

const FAILURE_CODES: Record<Exclude<TerminalCode, 'STUDY_COMPLETE'>, JobFailureReason> = {
    SESSION_ERRORED: 'FUSION-SESSION-ERRORED',
    LIMIT_EXCEEDED: 'FUSION-LIMIT-EXCEEDED',
}

// Either side can fail a run; only the destination can complete one, since it holds the results.
// A settled run is not among the unsettled ones, so a repeated or later report changes nothing.
async function applyTerminalReport(trx: DBExecutor, { id, studyId, role }: PartyRun, code: TerminalCode) {
    const runs = await unsettledRuns(trx, studyId)
    const run = runs.find((candidate) => candidate.id === id)
    if (!run) return
    if (code !== 'STUDY_COMPLETE') return failRuns(trx, studyId, runs, FAILURE_CODES[code])
    const isLaunched = run.status === 'LAUNCHING' || run.status === 'RUNNING'
    if (role === 'destination' && isLaunched) await completeRun(trx, studyId, run)
}

export const recordStatusReport = (db: DBExecutor, run: PartyRun, report: StatusReport): Promise<void> =>
    withTransaction(db, async (trx) => {
        if (report.terminal) await lockStudy(trx, run.studyId)
        await lockRun(trx, run.id)
        await insertStatusReport(trx, run, report)
        if (!report.terminal) return
        // A tunnel that has been replaced no longer speaks for the run.
        const latest = await latestKeyRow(trx, { legRunId: run.id, orgId: run.orgId })
        if (latest?.connectionId !== report.connectionId.toLowerCase()) return
        await applyTerminalReport(trx, run, report.terminal.code)
    })

// Each participant with its current job and what it was pinned to run with when the proposal was approved.
export async function currentSides(db: DBExecutor, studyId: string) {
    const participants = await db
        .selectFrom('fusionStudyOrg')
        .innerJoin('org', 'org.id', 'fusionStudyOrg.orgId')
        .select([
            'fusionStudyOrg.orgId',
            'fusionStudyOrg.role',
            'fusionStudyOrg.codeEnvSnapshot',
            'fusionStudyOrg.containerLocation',
            'org.slug',
            'org.name',
        ])
        .where('fusionStudyOrg.studyId', '=', studyId)
        .execute()
    return Promise.all(
        participants.map(async (side) => ({
            ...side,
            job: await latestJobQuery(db, studyId, { sourceOrgId: side.role === 'source' ? side.orgId : null })
                .select(['studyJob.id', 'studyJob.currentStatus'])
                .executeTakeFirst(),
        })),
    )
}

export type Side = Awaited<ReturnType<typeof currentSides>>[number]
type ApprovedSide = Side & { job: NonNullable<Side['job']> }

const isApproved = (side: Side): side is ApprovedSide => side.job?.currentStatus === 'CODE-APPROVED'

const prepareSideBuild = (studyId: string, { slug, name, job, codeEnvSnapshot, containerLocation }: ApprovedSide) => {
    if (!codeEnvSnapshot || !containerLocation) {
        throw new ActionFailure({ study: `cannot be built: ${name} has no code environment for its language.` })
    }
    return prepareJobBuild({
        studyJobId: job.id,
        studyId,
        orgSlug: slug,
        containerLocation,
        codeEnv: codeEnvSnapshot,
    })
}

// After the commit: a build started for an approval that rolled back would report on a run that does not exist.
async function buildSides(trx: DBExecutor, studyId: string, sides: ApprovedSide[]) {
    if (SIMULATE_CODE_BUILD) {
        for (const side of sides) await transitionJob(trx, side.job.id, 'JOB-READY', { actor: 'system' })
        return syncFusionRuns(trx, studyId)
    }
    const builds: Awaited<ReturnType<typeof prepareSideBuild>>[] = []
    for (const side of sides) builds.push(await prepareSideBuild(studyId, side))
    const afterCommit = localStorageContext.getStore()?.afterCommit
    // Without it the runs would wait for images nobody builds, and an open run blocks every retry.
    if (!afterCommit) throw new Error('fusion runs can only be formed in a transaction with an after-commit hook')
    afterCommit(async () => {
        try {
            for (const build of builds) await triggerBuildImageForJob(build)
        } catch (error) {
            logger.error('fusion: an image build could not be started', error, { studyId })
            await withTransaction(currentDb(), async (failTrx) => {
                await lockStudy(failTrx, studyId)
                const runs = await unsettledRuns(failTrx, studyId)
                if (runs.length > 0) await failRuns(failTrx, studyId, runs, 'FUSION-BUILD-NOT-STARTED')
            })
        }
    })
}

// Starts an attempt once every side's code is approved: a run per leg, then an image per side.
// Called after each approval; does nothing while a side is still undecided or an attempt is open.
export const formFusionRuns = (db: DBExecutor, studyId: string): Promise<void> =>
    withTransaction(db, async (trx) => {
        await lockStudy(trx, studyId)
        if ((await unsettledRuns(trx, studyId)).length > 0) return
        const sides = await currentSides(trx, studyId)
        if (sides.length === 0 || !sides.every(isApproved)) return
        const jobIdOf = new Map(sides.map((side) => [side.orgId, side.job.id]))

        const legs = await trx
            .selectFrom('fusionLeg')
            .leftJoin('fusionLegRun', 'fusionLegRun.legId', 'fusionLeg.id')
            .select((eb) => [
                'fusionLeg.id',
                'fusionLeg.sourceOrgId',
                'fusionLeg.destinationOrgId',
                eb.fn.max('fusionLegRun.attempt').as('lastAttempt'),
            ])
            .where('fusionLeg.studyId', '=', studyId)
            .groupBy('fusionLeg.id')
            .execute()
        await trx
            .insertInto('fusionLegRun')
            .values(
                legs.map((leg) => ({
                    legId: leg.id,
                    attempt: (leg.lastAttempt ?? 0) + 1,
                    sourceJobId: jobIdOf.get(leg.sourceOrgId)!,
                    destinationJobId: jobIdOf.get(leg.destinationOrgId)!,
                    relaySessionId: `rs-${randomUUID()}`,
                    sessionNonce: randomBytes(32).toString('base64url'),
                })),
            )
            .execute()
        logger.info('fusion.runs_formed', { studyId, legs: legs.length })
        await buildSides(trx, studyId, sides)
    })
