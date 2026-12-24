import { type Kysely, sql } from 'kysely'

// no backfill study: every existing study has one data organization, so is_fusion = false is already true of it
// no backfill study_job: source_org_id null means "the study's own organization", which is every existing job
// The fusion_* tables hold rows that only a fusion study creates, so they start empty.

const LIVE_RUN_STATUSES = sql`('PENDING', 'READY', 'LAUNCHING', 'RUNNING')`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
    // Stamped at creation like is_test_study: turning an organization's flag off must not change a
    // study that already spans organizations.
    await db.schema
        .alterTable('study')
        .addColumn('is_fusion', 'boolean', (col) => col.notNull().defaultTo(false))
        .execute()

    // Set only on a source organization's job; the destination's job keeps null. Not named org_id:
    // the enclave routes join study_job to study and filter on an unqualified org_id, which a
    // second column of that name would make ambiguous for the code already deployed.
    await db.schema
        .alterTable('study_job')
        .addColumn('source_org_id', 'uuid', (col) => col.references('org.id'))
        .execute()
    await sql`
        CREATE INDEX study_job_source_org_indx
        ON study_job (study_id)
        WHERE source_org_id IS NOT NULL
    `.execute(db)

    await db.schema.createType('fusion_org_role').asEnum(['destination', 'source']).execute()
    await db.schema
        .createType('fusion_leg_run_status')
        .asEnum(['PENDING', 'READY', 'LAUNCHING', 'RUNNING', 'COMPLETE', 'FAILED'])
        .execute()
    await db.schema.createType('fusion_review_stage').asEnum(['PROPOSAL', 'OUTPUTS']).execute()

    // The destination row repeats study.org_id on purpose, so permissions, the agreement gate and
    // the reviewer-key union read one table. No cascade from org: an organization that takes part
    // in a study must not be deletable out from under it.
    await db.schema
        .createTable('fusion_study_org')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`v7uuid()`))
        .addColumn('study_id', 'uuid', (col) => col.notNull().references('study.id').onDelete('cascade'))
        .addColumn('org_id', 'uuid', (col) => col.notNull().references('org.id'))
        .addColumn('role', sql`fusion_org_role`, (col) => col.notNull())
        // Snapshots taken when the proposal is approved, so a later key or code env edit cannot
        // change what an approved study runs with.
        .addColumn('pinned_public_key_pem', 'text')
        .addColumn('code_env_snapshot', 'jsonb')
        .addColumn('container_location', 'text')
        .addColumn('datasets', sql`text[]`)
        .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addUniqueConstraint('fusion_study_org_study_org_unique', ['study_id', 'org_id'])
        .execute()
    await sql`
        CREATE UNIQUE INDEX fusion_study_org_one_destination
        ON fusion_study_org (study_id)
        WHERE role = 'destination'
    `.execute(db)
    await db.schema.createIndex('fusion_study_org_org_indx').on('fusion_study_org').column('org_id').execute()

    // Configuration only. Its id is the legId of the tunnel contract.
    await db.schema
        .createTable('fusion_leg')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`v7uuid()`))
        .addColumn('study_id', 'uuid', (col) => col.notNull().references('study.id').onDelete('cascade'))
        .addColumn('source_org_id', 'uuid', (col) => col.notNull().references('org.id'))
        .addColumn('destination_org_id', 'uuid', (col) => col.notNull().references('org.id'))
        .addColumn('caps', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
        .addColumn('guards', 'jsonb')
        .addColumn('operations', 'jsonb')
        .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addUniqueConstraint('fusion_leg_study_source_unique', ['study_id', 'source_org_id'])
        .addCheckConstraint('fusion_leg_distinct_orgs', sql`source_org_id <> destination_org_id`)
        .execute()

    // One row per leg per attempt. The job columns are not unique: a re-run after a failure is a
    // new attempt on the same two jobs.
    await db.schema
        .createTable('fusion_leg_run')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`v7uuid()`))
        .addColumn('leg_id', 'uuid', (col) => col.notNull().references('fusion_leg.id').onDelete('cascade'))
        .addColumn('attempt', 'integer', (col) => col.notNull())
        .addColumn('destination_job_id', 'uuid', (col) => col.notNull().references('study_job.id').onDelete('cascade'))
        .addColumn('source_job_id', 'uuid', (col) => col.notNull().references('study_job.id').onDelete('cascade'))
        // Minted on insert and never updated: both sides of an attempt must see the same values.
        .addColumn('relay_session_id', 'text', (col) => col.notNull())
        .addColumn('session_nonce', 'text', (col) => col.notNull())
        .addColumn('status', sql`fusion_leg_run_status`, (col) => col.notNull().defaultTo('PENDING'))
        .addColumn('launch_window_started_at', 'timestamptz')
        .addColumn('launch_deadline_at', 'timestamptz')
        .addColumn('settled_at', 'timestamptz')
        .addColumn('failure_code', 'text')
        .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addUniqueConstraint('fusion_leg_run_leg_attempt_unique', ['leg_id', 'attempt'])
        .addUniqueConstraint('fusion_leg_run_relay_session_unique', ['relay_session_id'])
        .addCheckConstraint('fusion_leg_run_attempt_positive', sql`attempt > 0`)
        .execute()
    await sql`
        CREATE UNIQUE INDEX fusion_leg_run_one_unsettled
        ON fusion_leg_run (leg_id)
        WHERE status IN ${LIVE_RUN_STATUSES}
    `.execute(db)
    await db.schema
        .createIndex('fusion_leg_run_destination_job_indx')
        .on('fusion_leg_run')
        .column('destination_job_id')
        .execute()
    await db.schema.createIndex('fusion_leg_run_source_job_indx').on('fusion_leg_run').column('source_job_id').execute()

    // The key directory. Append-only: a restarted tunnel publishes a higher generation.
    await db.schema
        .createTable('fusion_tunnel_key')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`v7uuid()`))
        .addColumn('leg_run_id', 'uuid', (col) => col.notNull().references('fusion_leg_run.id').onDelete('cascade'))
        .addColumn('org_id', 'uuid', (col) => col.notNull().references('org.id'))
        .addColumn('job_id', 'uuid', (col) => col.notNull().references('study_job.id').onDelete('cascade'))
        .addColumn('generation', 'integer', (col) => col.notNull())
        .addColumn('connection_id', 'uuid', (col) => col.notNull())
        .addColumn('public_key', 'text', (col) => col.notNull())
        .addColumn('pop_key', 'text', (col) => col.notNull())
        .addColumn('fingerprint', 'text', (col) => col.notNull())
        .addColumn('key_signature', 'text', (col) => col.notNull())
        .addColumn('published_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addUniqueConstraint('fusion_tunnel_key_generation_unique', ['leg_run_id', 'org_id', 'generation'])
        .addCheckConstraint('fusion_tunnel_key_generation_positive', sql`generation > 0`)
        .execute()

    await db.schema
        .createTable('fusion_tunnel_status')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`v7uuid()`))
        .addColumn('leg_run_id', 'uuid', (col) => col.notNull().references('fusion_leg_run.id').onDelete('cascade'))
        .addColumn('org_id', 'uuid', (col) => col.notNull().references('org.id'))
        .addColumn('job_id', 'uuid', (col) => col.notNull().references('study_job.id').onDelete('cascade'))
        .addColumn('role', sql`fusion_org_role`, (col) => col.notNull())
        .addColumn('state', 'text', (col) => col.notNull())
        .addColumn('reason', 'text', (col) => col.notNull())
        .addColumn('terminal_code', 'text')
        .addColumn('rounds_completed', 'integer', (col) => col.notNull())
        .addColumn('caps_consumed', 'jsonb')
        // The tunnel's report as received: counters and identifiers only.
        .addColumn('report', 'jsonb', (col) => col.notNull())
        .addColumn('reported_at', 'timestamptz', (col) => col.notNull())
        .addColumn('received_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .execute()
    await sql`CREATE INDEX fusion_tunnel_status_run_indx ON fusion_tunnel_status (leg_run_id, received_at DESC)`.execute(
        db,
    )
    await sql`
        CREATE INDEX fusion_tunnel_status_consumed_indx
        ON fusion_tunnel_status (leg_run_id, role, received_at DESC)
        WHERE caps_consumed IS NOT NULL
    `.execute(db)

    // Proposal and outputs are one artefact decided by several organizations. Code needs no rows
    // here: each organization reviews its own job.
    await db.schema
        .createTable('fusion_review_decision')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`v7uuid()`))
        .addColumn('study_id', 'uuid', (col) => col.notNull().references('study.id').onDelete('cascade'))
        .addColumn('study_job_id', 'uuid', (col) => col.references('study_job.id').onDelete('cascade'))
        .addColumn('org_id', 'uuid', (col) => col.notNull().references('org.id'))
        .addColumn('stage', sql`fusion_review_stage`, (col) => col.notNull())
        .addColumn('round', 'integer', (col) => col.notNull())
        .addColumn('decision', sql`review_decision`, (col) => col.notNull())
        .addColumn('body', 'jsonb')
        // The decision is the organization's, so it outlives the reviewer's account.
        .addColumn('decided_by_user_id', 'uuid', (col) => col.references('user.id').onDelete('set null'))
        .addColumn('decided_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addUniqueConstraint('fusion_review_decision_once_per_round', ['study_id', 'org_id', 'stage', 'round'])
        .execute()

    // For the audit row an SI admin's fusion toggle writes.
    await sql`ALTER TYPE audit_record_type ADD VALUE IF NOT EXISTS 'ORG'`.execute(db)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
    // audit_record_type keeps 'ORG': Postgres cannot drop an enum value, and audit rows may use it.
    await db.schema.dropTable('fusion_review_decision').execute()
    await db.schema.dropTable('fusion_tunnel_status').execute()
    await db.schema.dropTable('fusion_tunnel_key').execute()
    await db.schema.dropTable('fusion_leg_run').execute()
    await db.schema.dropTable('fusion_leg').execute()
    await db.schema.dropTable('fusion_study_org').execute()
    await db.schema.dropType('fusion_review_stage').execute()
    await db.schema.dropType('fusion_leg_run_status').execute()
    await db.schema.dropType('fusion_org_role').execute()
    await sql`DROP INDEX study_job_source_org_indx`.execute(db)
    await db.schema.alterTable('study_job').dropColumn('source_org_id').execute()
    await db.schema.alterTable('study').dropColumn('is_fusion').execute()
}
