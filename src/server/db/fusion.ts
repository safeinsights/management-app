import { sql, type Expression } from 'kysely'
import type { DBExecutor } from '@/database'
import type { FusionLegRunStatus, FusionOrgRole, Language } from '@/database/types'
import { UUID_RE } from '@/lib/collaboration-documents'
import type { PublishKeyRequest, StatusReport, TerminalCode } from '@/server/fusion/schemas'
import { withTransaction } from '@/server/request-context'

// Every organization whose data a fusion study touches, the destination included. Empty for an
// ordinary study, so a permission rule that matches on it fails closed.
export const participatingOrgIdsOf = (studyId: Expression<string>) =>
    sql<
        string[]
    >`coalesce((select array_agg(fso.org_id) from fusion_study_org fso where fso.study_id = ${studyId}), '{}')`

export const fusionParticipants = (db: DBExecutor, studyId: string) =>
    db
        .selectFrom('fusionStudyOrg')
        .innerJoin('org', 'org.id', 'fusionStudyOrg.orgId')
        .select(['org.id as orgId', 'org.slug', 'org.name', 'fusionStudyOrg.role'])
        .where('fusionStudyOrg.studyId', '=', studyId)
        // The destination first, then sources by name, so every screen lists them the same way.
        .orderBy('fusionStudyOrg.role')
        .orderBy('org.name')
        .orderBy('org.slug')
        .execute()

export type FusionParticipant = Awaited<ReturnType<typeof fusionParticipants>>[number]

export const isFusionStudy = async (db: DBExecutor, studyId: string) =>
    (await db.selectFrom('study').select('isFusion').where('id', '=', studyId).executeTakeFirst())?.isFusion ?? false

// Slugs of the given enclaves that have no code environment a researcher could run this language in.
export async function orgsWithoutCodeEnv(db: DBExecutor, orgIds: string[], language: Language) {
    if (orgIds.length === 0) return []
    return db
        .selectFrom('org')
        .select(['org.slug', 'org.name'])
        .where('org.id', 'in', orgIds)
        .where((eb) =>
            eb.not(
                eb.exists(
                    eb
                        .selectFrom('orgCodeEnv')
                        .select('orgCodeEnv.id')
                        .whereRef('orgCodeEnv.orgId', '=', 'org.id')
                        .where('orgCodeEnv.language', '=', language)
                        .where('orgCodeEnv.isTesting', '=', false),
                ),
            ),
        )
        .execute()
}

// One leg per source, each ending at the destination. Caps start empty, which the tunnel reads as no limit.
export async function insertFusionParticipants(
    db: DBExecutor,
    { studyId, destinationOrgId, sourceOrgIds }: { studyId: string; destinationOrgId: string; sourceOrgIds: string[] },
) {
    await db
        .insertInto('fusionStudyOrg')
        .values([
            { studyId, orgId: destinationOrgId, role: 'destination' },
            ...sourceOrgIds.map((orgId) => ({ studyId, orgId, role: 'source' as const })),
        ])
        .execute()
    await db
        .insertInto('fusionLeg')
        .values(sourceOrgIds.map((sourceOrgId) => ({ studyId, sourceOrgId, destinationOrgId })))
        .execute()
}

// A run both sides may launch into. PENDING is still building its images.
const LIVE_RUN_STATUSES: FusionLegRunStatus[] = ['READY', 'LAUNCHING', 'RUNNING']

const runQuery = (db: DBExecutor, { studyId, legId, orgId }: { studyId: string; legId: string; orgId: string }) =>
    db
        .selectFrom('fusionLegRun')
        .innerJoin('fusionLeg', 'fusionLeg.id', 'fusionLegRun.legId')
        .innerJoin('study', 'study.id', 'fusionLeg.studyId')
        .innerJoin('org as sourceOrg', 'sourceOrg.id', 'fusionLeg.sourceOrgId')
        .innerJoin('org as destinationOrg', 'destinationOrg.id', 'fusionLeg.destinationOrgId')
        .select([
            'fusionLegRun.id',
            'fusionLegRun.relaySessionId',
            'fusionLegRun.sessionNonce',
            'fusionLegRun.sourceJobId',
            'fusionLegRun.destinationJobId',
            'fusionLeg.id as legId',
            'fusionLeg.studyId',
            'fusionLeg.sourceOrgId',
            'fusionLeg.destinationOrgId',
            'sourceOrg.slug as sourceSlug',
            'destinationOrg.slug as destinationSlug',
        ])
        .where('fusionLeg.id', '=', legId)
        .where('fusionLeg.studyId', '=', studyId)
        .where('study.isFusion', '=', true)
        .where((eb) => eb.or([eb('fusionLeg.sourceOrgId', '=', orgId), eb('fusionLeg.destinationOrgId', '=', orgId)]))

type RunRow = NonNullable<Awaited<ReturnType<ReturnType<typeof runQuery>['executeTakeFirst']>>>

// The run as one organization sees it: its own role and job, and who is on the other end.
const asParty = (run: RunRow, orgId: string) => {
    const role: FusionOrgRole = run.sourceOrgId === orgId ? 'source' : 'destination'
    const isSource = role === 'source'
    return {
        id: run.id,
        studyId: run.studyId,
        legId: run.legId,
        relaySessionId: run.relaySessionId,
        sessionNonce: run.sessionNonce,
        role,
        orgId,
        jobId: isSource ? run.sourceJobId : run.destinationJobId,
        peerOrgId: isSource ? run.destinationOrgId : run.sourceOrgId,
        peerOrgSlug: isSource ? run.destinationSlug : run.sourceSlug,
        peerJobId: isSource ? run.destinationJobId : run.sourceJobId,
        direction: `${run.sourceSlug}->${run.destinationSlug}`,
    }
}

export type PartyRun = ReturnType<typeof asParty>

type LegScope = { studyId: string; legId: string; orgId: string }

// Null when the organization is not on the leg, or the leg has no live run. The ids are whatever
// the caller sent, so they are checked before Postgres is asked to read them as uuids.
export async function legRunForParty(db: DBExecutor, scope: LegScope): Promise<PartyRun | null> {
    if (![scope.studyId, scope.legId].every((id) => UUID_RE.test(id))) return null
    const run = await runQuery(db, scope).where('fusionLegRun.status', 'in', LIVE_RUN_STATUSES).executeTakeFirst()
    return run ? asParty(run, scope.orgId) : null
}

// The attempt a report belongs to, live or settled, found by the connection that sent it: attempts
// reuse the same jobs, and a late report from one must not count against the next.
export async function legRunForConnection(
    db: DBExecutor,
    { connectionId, ...scope }: LegScope & { connectionId: string },
): Promise<PartyRun | null> {
    if (![scope.studyId, scope.legId].every((id) => UUID_RE.test(id))) return null
    const run = await runQuery(db, scope)
        .innerJoin('fusionTunnelKey', 'fusionTunnelKey.legRunId', 'fusionLegRun.id')
        .where('fusionTunnelKey.orgId', '=', scope.orgId)
        .where('fusionTunnelKey.connectionId', '=', connectionId)
        .orderBy('fusionLegRun.attempt', 'desc')
        .limit(1)
        .executeTakeFirst()
    return run ? asParty(run, scope.orgId) : null
}

// The organization's newest tunnel in a run. An older row is a tunnel that has been replaced.
export const latestKeyRow = (db: DBExecutor, { legRunId, orgId }: { legRunId: string; orgId: string }) =>
    db
        .selectFrom('fusionTunnelKey')
        .select(['jobId', 'generation', 'connectionId', 'publicKey', 'popKey', 'fingerprint', 'keySignature'])
        .where('legRunId', '=', legRunId)
        .where('orgId', '=', orgId)
        .orderBy('generation', 'desc')
        .limit(1)
        .executeTakeFirst()

export type TunnelKeyRow = NonNullable<Awaited<ReturnType<typeof latestKeyRow>>>

const lockRun = (db: DBExecutor, legRunId: string) =>
    db.selectFrom('fusionLegRun').select('status').where('id', '=', legRunId).forUpdate().executeTakeFirstOrThrow()

type KeyBlob = Pick<PublishKeyRequest, 'connectionId' | 'publicKey' | 'popKey' | 'fingerprint' | 'keySignature'>

// Returns the generation the directory assigned, or null when the run settled in the meantime. The
// lock on the run is what keeps two publishes from taking the same number.
export const publishTunnelKey = (db: DBExecutor, run: PartyRun, blob: KeyBlob): Promise<number | null> =>
    withTransaction(db, async (trx) => {
        const { status } = await lockRun(trx, run.id)
        if (!LIVE_RUN_STATUSES.includes(status)) return null
        const latest = await latestKeyRow(trx, { legRunId: run.id, orgId: run.orgId })
        const generation = (latest?.generation ?? 0) + 1
        await trx
            .insertInto('fusionTunnelKey')
            .values({
                legRunId: run.id,
                orgId: run.orgId,
                jobId: run.jobId,
                generation,
                connectionId: blob.connectionId,
                publicKey: blob.publicKey,
                popKey: blob.popKey,
                fingerprint: blob.fingerprint,
                keySignature: blob.keySignature,
            })
            .execute()
        return generation
    })

// A Setup App resends a report until its tunnel has been told it arrived, so the same one can come
// twice and is stored once.
async function insertStatusReport(db: DBExecutor, run: PartyRun, report: StatusReport) {
    const stored = await db
        .selectFrom('fusionTunnelStatus')
        .select('id')
        .where('legRunId', '=', run.id)
        .where('orgId', '=', run.orgId)
        .where('report', '=', sql<StatusReport>`${JSON.stringify(report)}::jsonb`)
        .executeTakeFirst()
    if (stored) return
    await db
        .insertInto('fusionTunnelStatus')
        .values({
            legRunId: run.id,
            orgId: run.orgId,
            jobId: run.jobId,
            role: run.role,
            state: report.state,
            reason: report.reason,
            terminalCode: report.terminal?.code ?? null,
            roundsCompleted: report.roundsCompleted,
            capsConsumed: report.caps?.consumed ?? null,
            report,
            reportedAt: new Date(report.reportedAt),
        })
        .execute()
}

const FAILURE_CODES: Record<Exclude<TerminalCode, 'STUDY_COMPLETE'>, string> = {
    SESSION_ERRORED: 'FUSION-SESSION-ERRORED',
    LIMIT_EXCEEDED: 'FUSION-LIMIT-EXCEEDED',
}

// Either side can fail a run; only the destination can complete one, since it holds the results.
// A settled run matches neither update, so a repeated or later report changes nothing.
async function applyTerminalReport(db: DBExecutor, run: PartyRun, code: TerminalCode) {
    if (code !== 'STUDY_COMPLETE') {
        await db
            .updateTable('fusionLegRun')
            .set({ status: 'FAILED', failureCode: FAILURE_CODES[code], settledAt: new Date() })
            .where('id', '=', run.id)
            .where('status', 'in', LIVE_RUN_STATUSES)
            .execute()
        return
    }
    if (run.role !== 'destination') return
    await db
        .updateTable('fusionLegRun')
        .set({ status: 'COMPLETE', settledAt: new Date() })
        .where('id', '=', run.id)
        .where('status', 'in', ['LAUNCHING', 'RUNNING'])
        .execute()
}

export const recordStatusReport = (db: DBExecutor, run: PartyRun, report: StatusReport): Promise<void> =>
    withTransaction(db, async (trx) => {
        await lockRun(trx, run.id)
        await insertStatusReport(trx, run, report)
        if (!report.terminal) return
        // A tunnel that has been replaced no longer speaks for the run.
        const latest = await latestKeyRow(trx, { legRunId: run.id, orgId: run.orgId })
        if (latest?.connectionId !== report.connectionId.toLowerCase()) return
        await applyTerminalReport(trx, run, report.terminal.code)
    })

// What the leg has spent over all its attempts. The counters only grow, so the largest is the
// newest, and a report that arrives late cannot hand a restarted tunnel its budget back.
export async function consumedByLeg(db: DBExecutor, legId: string) {
    const largest = (field: string) =>
        sql<string | null>`max((fusion_tunnel_status.caps_consumed ->> ${field}::text)::bigint)`
    const row = await db
        .selectFrom('fusionTunnelStatus')
        .innerJoin('fusionLegRun', 'fusionLegRun.id', 'fusionTunnelStatus.legRunId')
        .select([
            largest('rounds').as('rounds'),
            largest('responsePlaintextBytes').as('responsePlaintextBytes'),
            largest('queryPlaintextBytes').as('queryPlaintextBytes'),
        ])
        .where('fusionLegRun.legId', '=', legId)
        .where('fusionTunnelStatus.role', '=', 'source')
        .where('fusionTunnelStatus.capsConsumed', 'is not', null)
        .executeTakeFirstOrThrow()
    if (row.rounds === null) return null
    return {
        rounds: Number(row.rounds),
        responsePlaintextBytes: Number(row.responsePlaintextBytes),
        queryPlaintextBytes: Number(row.queryPlaintextBytes),
    }
}

// Fails a run whose other side never launched. There is no scheduler for it: each request that
// touches the leg settles it first.
export const settleFusionRuns = (db: DBExecutor, legId: string) =>
    UUID_RE.test(legId)
        ? db
              .updateTable('fusionLegRun')
              .set({ status: 'FAILED', failureCode: 'FUSION-LAUNCH-WINDOW-EXPIRED', settledAt: new Date() })
              .where('legId', '=', legId)
              .where('status', '=', 'LAUNCHING')
              .where('launchDeadlineAt', '<', new Date())
              .execute()
        : Promise.resolve([])
