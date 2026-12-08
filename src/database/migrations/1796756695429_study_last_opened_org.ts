import { type Kysely, sql } from 'kysely'

// OTTER-1078: a person in both the lab and the Data Partner of a study must not clear one side's
// unread dot by opening the study on the other side, so each stamp records the org it was made for.

// One old stamp cleared both sides, so it now counts for the lab and, outside drafts, for the Data
// Partner: nothing reads as unread at deploy. `studyId` scopes the unit test to its own study.
export async function backfillStudyLastOpenedOrg(db: Kysely<unknown>, studyId?: string): Promise<void> {
    const scope = studyId ? sql`AND study.id = ${studyId}::uuid` : sql``

    await sql`
        UPDATE study_last_opened SET org_id = study.submitted_by_org_id
        FROM study
        WHERE study.id = study_last_opened.study_id
          AND (study_last_opened.org_id IS NULL
               OR study_last_opened.org_id NOT IN (study.org_id, study.submitted_by_org_id))
          ${scope}
    `.execute(db)

    await sql`
        INSERT INTO study_last_opened (study_id, user_id, org_id, opened_at)
        SELECT slo.study_id, slo.user_id, study.org_id, slo.opened_at
        FROM study_last_opened slo
        JOIN study ON study.id = slo.study_id
        WHERE slo.org_id = study.submitted_by_org_id AND study.status <> 'DRAFT'
          ${scope}
        ON CONFLICT (user_id, study_id, org_id) DO NOTHING
    `.execute(db)
}

export async function up(db: Kysely<unknown>): Promise<void> {
    await db.schema
        .alterTable('study_last_opened')
        .addColumn('org_id', 'uuid', (col) => col.references('org.id').onDelete('cascade'))
        .execute()

    await db.schema.alterTable('study_last_opened').dropConstraint('study_last_opened_user_study_unique').execute()
    await db.schema
        .alterTable('study_last_opened')
        .addUniqueConstraint('study_last_opened_user_study_org_unique', ['user_id', 'study_id', 'org_id'])
        .execute()

    await backfillStudyLastOpenedOrg(db)

    await db.schema
        .alterTable('study_last_opened')
        .alterColumn('org_id', (col) => col.setNotNull())
        .execute()
}

// Lossy: the two sides merge into one row per person and study, keeping the newest stamp.
export async function down(db: Kysely<unknown>): Promise<void> {
    await sql`
        DELETE FROM study_last_opened slo
        USING study_last_opened newer
        WHERE newer.user_id = slo.user_id
          AND newer.study_id = slo.study_id
          AND (newer.opened_at, newer.id) > (slo.opened_at, slo.id)
    `.execute(db)

    await db.schema.alterTable('study_last_opened').dropConstraint('study_last_opened_user_study_org_unique').execute()
    await db.schema.alterTable('study_last_opened').dropColumn('org_id').execute()
    await db.schema
        .alterTable('study_last_opened')
        .addUniqueConstraint('study_last_opened_user_study_unique', ['user_id', 'study_id'])
        .execute()
}
