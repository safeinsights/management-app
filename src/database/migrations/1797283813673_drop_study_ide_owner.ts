import { type Kysely } from 'kysely'

// Every researcher with IDE access now shares the study's one MicroVM, so the OTTER-693 lock is gone.
export async function up(db: Kysely<unknown>): Promise<void> {
    await db.schema.alterTable('study').dropColumn('ide_owner_id').execute()
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await db.schema
        .alterTable('study')
        .addColumn('ide_owner_id', 'uuid', (col) => col.references('user.id'))
        .execute()
    await db.schema.createIndex('study_ide_owner_indx').on('study').column('ide_owner_id').execute()
}
