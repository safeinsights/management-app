import { type Kysely, sql } from 'kysely'

// Pinned copy of the degree labels, so the remap keeps its meaning when the app's list changes again.
// 'Ph.D.' is what the sample-data seed wrote.
export const DEGREE_REMAP: Record<string, string> = {
    "Master's degree (M.A., M.S., M.Ed.)": "Master's degree (M.A., M.S., M.Ed., MBA)",
    MBA: "Master's degree (M.A., M.S., M.Ed., MBA)",
    'Doctoral level degree': 'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
    'Ph.D.': 'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
}

export async function carryOverProfileData(db: Kysely<unknown>) {
    for (const [from, to] of Object.entries(DEGREE_REMAP)) {
        await sql`UPDATE researcher_profile SET education_degree = ${to} WHERE education_degree = ${from}`.execute(db)
    }

    await sql`
        UPDATE researcher_profile
        SET professional_background_url = btrim(detailed_publications_url)
        WHERE btrim(coalesce(detailed_publications_url, '')) <> ''
    `.execute(db)

    await sql`
        INSERT INTO researcher_research_work (user_id, description, url, sort_order)
        SELECT profile.user_id, '', btrim(featured.url), featured.position - 1
        FROM researcher_profile AS profile
        CROSS JOIN LATERAL unnest(profile.featured_publications_urls) WITH ORDINALITY AS featured (url, position)
        WHERE btrim(featured.url) <> ''
    `.execute(db)
}

// no backfill researcher_profile: the old page never asked for a completion year or additional details.
// saved_at stays null on purpose: an old-page profile counts as never saved until its owner confirms it.
export async function up(db: Kysely<unknown>): Promise<void> {
    await db.schema
        .alterTable('researcher_profile')
        .addColumn('education_expected_completion_year', 'integer')
        .addColumn('professional_background_url', 'text')
        .addColumn('additional_details', 'jsonb')
        .addColumn('saved_at', 'timestamptz')
        .execute()

    await db.schema
        .createTable('researcher_research_work')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`v7uuid()`))
        .addColumn('user_id', 'uuid', (col) =>
            col.notNull().references('researcher_profile.user_id').onDelete('cascade'),
        )
        .addColumn('description', 'text', (col) => col.notNull())
        .addColumn('url', 'text', (col) => col.notNull())
        .addColumn('sort_order', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .execute()

    await db.schema
        .createIndex('researcher_research_work_user_id_idx')
        .on('researcher_research_work')
        .column('user_id')
        .execute()

    await carryOverProfileData(db)
}

// The degree remap is not undone: two old labels map to one new one.
export async function down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable('researcher_research_work').ifExists().execute()
    await db.schema
        .alterTable('researcher_profile')
        .dropColumn('education_expected_completion_year')
        .dropColumn('professional_background_url')
        .dropColumn('additional_details')
        .dropColumn('saved_at')
        .execute()
}
