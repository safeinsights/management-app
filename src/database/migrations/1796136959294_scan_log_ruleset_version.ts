import { type Kysely } from 'kysely'

// no backfill study_job_file: earlier scans ran the iac repo's Semgrep rules, which had no version
export async function up(db: Kysely<unknown>): Promise<void> {
    await db.schema.alterTable('study_job_file').addColumn('semgrep_ruleset_version', 'text').execute()
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await db.schema.alterTable('study_job_file').dropColumn('semgrep_ruleset_version').execute()
}
