import { type Kysely } from 'kysely'

// Each claim gets a new id, and a build's callbacks carry it, so a late callback from a timed-out
// build cannot change the row of a newer one.
export async function up(db: Kysely<unknown>): Promise<void> {
    // no backfill microvm_image: no environment has built an image yet; a row without an id matches no callback, and the next claim sets one.
    await db.schema.alterTable('microvm_image').addColumn('build_attempt_id', 'uuid').execute()
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await db.schema.alterTable('microvm_image').dropColumn('build_attempt_id').execute()
}
