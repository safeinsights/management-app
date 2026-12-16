import { sql, type Expression } from 'kysely'
import type { DBExecutor } from '@/database'
import type { Language } from '@/database/types'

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
