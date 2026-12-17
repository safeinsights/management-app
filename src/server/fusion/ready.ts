import { sql, type DBExecutor } from '@/database'
import type { FusionLegRunStatus, StudyJobStatus } from '@/database/types'
import logger from '@/lib/logger'
import { isFusionEnabledOrg } from '@/server/db/fusion-flags'
import { settleFusionRunsOfOrg } from './runs'
import { relayEndpoint } from './signing'

const LIVE_RUN_STATUSES: FusionLegRunStatus[] = ['READY', 'LAUNCHING', 'RUNNING']
const LAUNCHABLE_JOB_STATUSES: StudyJobStatus[] = ['JOB-READY', 'JOB-PROVISIONING', 'JOB-RUNNING']

// One row per leg of each job this organization has in a live run, seen from its own side.
const liveLegs = (db: DBExecutor, orgId: string) => {
    const isSource = sql<boolean>`fusion_leg.source_org_id = ${orgId}`
    return db
        .selectFrom('fusionLegRun')
        .innerJoin('fusionLeg', 'fusionLeg.id', 'fusionLegRun.legId')
        .innerJoin('study', 'study.id', 'fusionLeg.studyId')
        .innerJoin('org as sourceOrg', 'sourceOrg.id', 'fusionLeg.sourceOrgId')
        .innerJoin('org as destinationOrg', 'destinationOrg.id', 'fusionLeg.destinationOrgId')
        .innerJoin('studyJob', (join) =>
            join.on(
                'studyJob.id',
                '=',
                sql<string>`case when ${isSource} then fusion_leg_run.source_job_id else fusion_leg_run.destination_job_id end`,
            ),
        )
        .innerJoin('fusionStudyOrg as own', (join) =>
            join.onRef('own.studyId', '=', 'study.id').on('own.orgId', '=', orgId),
        )
        .innerJoin('fusionStudyOrg as peer', (join) =>
            join
                .onRef('peer.studyId', '=', 'study.id')
                .on(
                    'peer.orgId',
                    '=',
                    sql<string>`case when ${isSource} then fusion_leg.destination_org_id else fusion_leg.source_org_id end`,
                ),
        )
        .select([
            'studyJob.id as jobId',
            'study.id as studyId',
            'studyJob.createdAt as requestedAt',
            'studyJob.currentStatus as status',
            'study.title',
            'study.dataSources',
            'study.outputMimeType',
            'study.researcherId',
            'own.role',
            'own.containerLocation',
            'fusionLeg.id as legId',
            'fusionLeg.caps',
            'fusionLeg.guards',
            'fusionLeg.operations',
            'sourceOrg.slug as sourceSlug',
            'destinationOrg.slug as destinationSlug',
            'peer.pinnedPublicKeyPem',
        ])
        .where('study.status', '=', 'APPROVED')
        .where('study.isFusion', '=', true)
        .where((eb) => eb.or([eb('fusionLeg.sourceOrgId', '=', orgId), eb('fusionLeg.destinationOrgId', '=', orgId)]))
        .where('fusionLegRun.status', 'in', LIVE_RUN_STATUSES)
        .where('studyJob.currentStatus', 'in', LAUNCHABLE_JOB_STATUSES)
        .orderBy('studyJob.id')
        .orderBy('sourceOrg.slug')
        .execute()
}

type LiveLeg = Awaited<ReturnType<typeof liveLegs>>[number]

const legEntry = (leg: LiveLeg) => ({
    legId: leg.legId,
    role: leg.role,
    peerOrgSlug: leg.role === 'source' ? leg.destinationSlug : leg.sourceSlug,
    // The key as it was when the study was approved, so a later key change cannot swap in another peer.
    peerOrgPublicKeyPem: leg.pinnedPublicKeyPem,
    direction: `${leg.sourceSlug}->${leg.destinationSlug}`,
    caps: leg.caps,
    ...(leg.guards ? { guards: leg.guards } : {}),
    ...(leg.operations ? { operations: leg.operations } : {}),
})

// A tunnel without its peer's key could not be told apart from one talking to somebody else.
const hasPinnedPeers = (legs: LiveLeg[]) => {
    const isPinned = legs.every((leg) => leg.pinnedPublicKeyPem)
    if (!isPinned) logger.error('fusion: a job was held back, its peer has no pinned key', { jobId: legs[0].jobId })
    return isPinned
}

const jobEntry = (legs: LiveLeg[], endpoint: string) => {
    const [job] = legs
    return {
        jobId: job.jobId,
        studyId: job.studyId,
        requestedAt: job.requestedAt,
        status: job.status,
        title: job.title,
        // The study's list names the destination's data, which is not a source's to mount.
        dataSources: job.role === 'source' ? [] : job.dataSources,
        outputMimeType: job.outputMimeType,
        researcherId: job.researcherId,
        containerLocation: `${job.containerLocation}:${job.jobId}`,
        fusion: { relayEndpoint: endpoint, legs: legs.map(legEntry) },
    }
}

// The fusion jobs an organization may launch. Anything wrong here is logged and leaves them out, so
// that it can never hold up the organization's ordinary jobs on the same poll.
export async function fusionReadyJobs(db: DBExecutor, orgId: string) {
    if (!(await isFusionEnabledOrg(db, orgId))) return []
    try {
        await settleFusionRunsOfOrg(db, orgId)
        const byJob = Map.groupBy(await liveLegs(db, orgId), (leg) => leg.jobId)
        if (byJob.size === 0) return []
        const endpoint = await relayEndpoint()
        return [...byJob.values()].filter(hasPinnedPeers).map((legs) => jobEntry(legs, endpoint))
    } catch (error) {
        logger.error('fusion: the ready jobs could not be listed', error, { orgId })
        return []
    }
}
