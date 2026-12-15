import { sql } from 'kysely'
import { type DBExecutor } from '@/database'

const fusionEnabled = sql<boolean>`coalesce((org.settings->>'fusionEnabled')::boolean, false)`

export const isFusionEnabledOrg = async (db: DBExecutor, orgId: string) =>
    Boolean(
        await db
            .selectFrom('org')
            .select('id')
            .where('id', '=', orgId)
            .where(fusionEnabled, '=', true)
            .executeTakeFirst(),
    )

export const fusionEnabledOrgIds = async (db: DBExecutor, orgIds: string[]) => {
    if (orgIds.length === 0) return []
    const rows = await db
        .selectFrom('org')
        .select('id')
        .where('id', 'in', orgIds)
        .where(fusionEnabled, '=', true)
        .execute()
    return rows.map((row) => row.id)
}

export const fusionEnabledEnclaves = (db: DBExecutor) =>
    db
        .selectFrom('org')
        .select(['org.id', 'org.slug', 'org.name'])
        .where('org.type', '=', 'enclave')
        .where(fusionEnabled, '=', true)
        .orderBy('org.name')
        .execute()

// Writes the one key, so an enclave's publicKey is never part of the update.
export const setOrgFusionEnabled = (db: DBExecutor, { orgId, enabled }: { orgId: string; enabled: boolean }) =>
    db
        .updateTable('org')
        .set({ settings: sql`jsonb_set(org.settings, '{fusionEnabled}', to_jsonb(${enabled}::boolean))` })
        .where('id', '=', orgId)
        .returning(['id', 'slug', 'settings'])
        .executeTakeFirst()
