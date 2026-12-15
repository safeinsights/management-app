import { type Kysely, sql } from 'kysely'

// Rows saved before dockerImageRefSchema rejected a scheme still carry one ("https://registry/img").
// Every MicroVM image is keyed by the url as stored, and a url with a scheme fails its build, so the
// stored urls are made plain once here instead of each reader normalising them.
const SCHEME = '^[a-z][a-z0-9+.-]*://'

export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        update org_code_env
        set url = regexp_replace(btrim(url), ${SCHEME}, '', 'i')
        where btrim(url) ~* ${SCHEME}
    `.execute(db)
    await sql`
        update study
        set code_env_snapshot = jsonb_set(
            code_env_snapshot,
            '{url}',
            to_jsonb(regexp_replace(btrim(code_env_snapshot->>'url'), ${SCHEME}, '', 'i'))
        )
        where btrim(code_env_snapshot->>'url') ~* ${SCHEME}
    `.execute(db)
}

// The scheme carried nothing the image reference needs, so there is nothing to put back.
export async function down(): Promise<void> {}
