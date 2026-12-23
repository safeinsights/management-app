import {
    CamelCasePlugin,
    DummyDriver,
    Kysely,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
    sql,
} from 'kysely'
import { FileMigrationProvider, type Migration } from 'kysely/migration'
import { describe, expect, it } from '@/tests/unit.helpers'
import { evaluateFindings, unloadedMigrations } from './migration-checks.mjs'
import { createSqlRecorder, namedExports, runSquawk, toSqlFile, type SquawkFinding } from './migration-sql'

async function record(migration: Migration) {
    const recorder = createSqlRecorder()
    const db = new Kysely<unknown>({
        dialect: {
            createAdapter: () => new PostgresAdapter(),
            createDriver: () => new DummyDriver(),
            createIntrospector: (kysely) => new PostgresIntrospector(kysely),
            createQueryCompiler: () => new PostgresQueryCompiler(),
        },
        plugins: [new CamelCasePlugin()],
        log: recorder.log,
    })
    await sql`select 'bookkeeping'`.execute(db)
    await recorder.wrap('1790000000000_example', migration).up(db)
    await sql`select 'bookkeeping'`.execute(db)
    return recorder.statements
}

async function lint(up: Migration['up'], hasContractLabel = false) {
    const { ok, blocking } = evaluateFindings({ findings: runSquawk(await record({ up })), hasContractLabel })
    return { ok, rules: blocking.map((finding: SquawkFinding) => finding.rule_name) }
}

const dropColumn: Migration['up'] = (db) => db.schema.alterTable('study').dropColumn('ideOwnerId').execute()

describe('createSqlRecorder', () => {
    it('keeps only the SQL of up(), in order', async () => {
        const statements = await record({
            up: async (db) => {
                await db.schema.alterTable('study').addColumn('firstNote', 'text').execute()
                await db.schema.alterTable('study').addColumn('secondNote', 'text').execute()
            },
            down: dropColumn,
        })
        expect([...statements]).toEqual([
            [
                '1790000000000_example',
                [
                    'alter table "study" add column "first_note" text',
                    'alter table "study" add column "second_note" text',
                ],
            ],
        ])
    })
})

describe('namedExports', () => {
    it.each([
        ['loads a named up()', { up: dropColumn }, []],
        ['does not load an up() that is only in the default export', { default: { up: dropColumn } }, ['1_example']],
    ])('%s', async (_, module, unloaded) => {
        const loaded = await new FileMigrationProvider({
            fs: { readdir: async () => ['1_example.ts'] },
            path: { join: (...parts) => parts.join('/') },
            migrationFolder: 'migrations',
            import: async () => namedExports(module),
        }).getMigrations()
        expect(unloadedMigrations(new Set(['1_example']), loaded)).toEqual(unloaded)
    })
})

describe('runSquawk', () => {
    it('passes a normal additive migration', async () => {
        const result = await lint(async (db) => {
            await db.schema
                .createTable('studyNote')
                .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`v7uuid()`))
                .addColumn('studyId', 'uuid', (col) => col.notNull().references('study.id'))
                .addColumn('createdAt', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
                .execute()
            await db.schema.alterTable('studyNote').addUniqueConstraint('study_note_uq', ['studyId']).execute()
            await db.schema.createIndex('study_note_study_idx').on('studyNote').column('studyId').execute()
            await sql`CREATE INDEX study_note_created_idx ON study_note (created_at)`.execute(db)
            await db.schema.alterTable('study').addColumn('note', 'text').execute()
            await db.schema
                .alterTable('study')
                .addColumn('noteOrgId', 'uuid', (col) => col.references('org.id'))
                .execute()
            await db.schema
                .alterTable('study')
                .addColumn('notedAt', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
                .execute()
            await sql`ALTER TYPE study_status ADD VALUE 'EXAMPLE'`.execute(db)
        })
        expect(result).toEqual({ ok: true, rules: [] })
    })

    it('fails a dropped column unless the PR has the contract label', async () => {
        expect(await lint(dropColumn)).toEqual({ ok: false, rules: ['ban-drop-column'] })
        expect(await lint(dropColumn, true)).toEqual({ ok: true, rules: ['ban-drop-column'] })
    })

    it.each<[string, Migration['up']]>([
        ['ban-drop-table', (db) => db.schema.dropTable('study').execute()],
        ['ban-drop-index', (db) => db.schema.dropIndex('study_idx').execute()],
        ['ban-drop-trigger', async (db) => void (await sql`DROP TRIGGER t ON study`.execute(db))],
        ['ban-drop-policy', async (db) => void (await sql`DROP POLICY p ON study`.execute(db))],
        [
            'ban-drop-not-null',
            (db) =>
                db.schema
                    .alterTable('study')
                    .alterColumn('title', (col) => col.dropNotNull())
                    .execute(),
        ],
        ['renaming-column', (db) => db.schema.alterTable('study').renameColumn('title', 'name').execute()],
        ['renaming-table', (db) => db.schema.alterTable('study').renameTo('project').execute()],
        [
            'renaming-object',
            async (db) => void (await sql`ALTER TYPE study_status RENAME VALUE 'A' TO 'B'`.execute(db)),
        ],
        [
            'changing-column-type',
            (db) =>
                db.schema
                    .alterTable('study')
                    .alterColumn('title', (col) => col.setDataType('varchar(10)'))
                    .execute(),
        ],
        [
            'adding-not-nullable-field',
            (db) =>
                db.schema
                    .alterTable('study')
                    .alterColumn('title', (col) => col.setNotNull())
                    .execute(),
        ],
        [
            'adding-required-field',
            (db) =>
                db.schema
                    .alterTable('study')
                    .addColumn('note', 'text', (col) => col.notNull())
                    .execute(),
        ],
        [
            'require-concurrent-index-creation',
            (db) => db.schema.createIndex('study_title_idx').on('study').column('title').execute(),
        ],
        [
            'disallowed-unique-constraint',
            (db) => db.schema.alterTable('study').addUniqueConstraint('study_title_uq', ['title']).execute(),
        ],
        [
            'constraint-missing-not-valid',
            (db) =>
                db.schema
                    .alterTable('study')
                    .addCheckConstraint('study_title_ck', sql`title <> ''`)
                    .execute(),
        ],
        [
            'adding-field-with-default',
            (db) =>
                db.schema
                    .alterTable('study')
                    .addColumn('noteId', 'uuid', (col) => col.notNull().defaultTo(sql`v7uuid()`))
                    .execute(),
        ],
        [
            'adding-serial-primary-key-field',
            async (db) => void (await sql`ALTER TABLE study ADD COLUMN n bigserial PRIMARY KEY`.execute(db)),
        ],
        [
            'ban-alter-identity',
            async (db) => void (await sql`ALTER TABLE study ALTER COLUMN n DROP IDENTITY`.execute(db)),
        ],
        ['ban-set-schema', async (db) => void (await sql`ALTER TABLE study SET SCHEMA other`.execute(db))],
        ['truncate-table', async (db) => void (await sql`TRUNCATE study`.execute(db))],
        ['truncate-table', async (db) => void (await sql`SELECT 1; -- x\n truncate study CASCADE`.execute(db))],
        ['require-concurrent-reindex', async (db) => void (await sql`REINDEX TABLE study`.execute(db))],
        [
            'ban-alter-domain-with-add-constraint',
            async (db) => void (await sql`ALTER DOMAIN score ADD CONSTRAINT score_ck CHECK (VALUE > 0)`.execute(db)),
        ],
        [
            'transaction-nesting',
            async (db) => {
                await sql`COMMIT`.execute(db)
                await sql`CREATE INDEX CONCURRENTLY study_title_idx ON study (title)`.execute(db)
            },
        ],
        ['syntax-error', async (db) => void (await sql`ALTER TABEL study`.execute(db))],
    ])('fails on %s', async (rule, up) => {
        const { ok, rules } = await lint(up)
        expect(ok).toBe(false)
        expect(rules).toContain(rule)
    })

    it.each([
        `ADD COLUMN score integer CHECK (score >= 0)`,
        `ADD score integer CHECK (score >= 0)`,
        `ADD COLUMN note text, ADD COLUMN price numeric(10, 2) CONSTRAINT price_ck CHECK (price > 0)`,
        `ADD COLUMN org_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' REFERENCES org (id)`,
    ])('fails on a column whose constraint scans the table: %s', async (action) => {
        const result = await lint(async (db) => void (await sql.raw(`ALTER TABLE "study" ${action}`).execute(db)))
        expect(result).toEqual({ ok: false, rules: ['adding-column-with-constraint'] })
    })

    it.each([
        `ALTER TABLE study VALIDATE CONSTRAINT study_reviewer_id_fkey; ALTER TABLE study ALTER COLUMN reviewer_id SET NOT NULL`,
        `ALTER TABLE study VALIDATE CONSTRAINT study_reviewer_id_fkey, ALTER "reviewer_id" SET NOT NULL`,
    ])('fails on SET NOT NULL after a validated constraint: %s', async (statement) => {
        const up: Migration['up'] = async (db) => void (await sql.raw(statement).execute(db))
        expect(await lint(up)).toEqual({ ok: false, rules: ['set-not-null'] })
        expect(await lint(up, true)).toEqual({ ok: true, rules: ['set-not-null'] })
    })

    it('passes SET NOT NULL on a table that the PR creates', async () => {
        const result = await lint(async (db) => {
            await sql`CREATE TABLE note (id uuid, title text)`.execute(db)
            await sql`ALTER TABLE note ALTER COLUMN title SET NOT NULL`.execute(db)
        })
        expect(result).toEqual({ ok: true, rules: [] })
    })

    it.each([
        `CREATE TABLE "Study" (id uuid); ALTER TABLE study ADD COLUMN score bigint CHECK (score >= 0)`,
        `CREATE TABLE "study-note" (id uuid); ALTER TABLE study_note ADD COLUMN score bigint CHECK (score >= 0)`,
    ])('does not mistake an existing table for a new one with a similar name: %s', async (statement) => {
        const result = await lint(async (db) => void (await sql.raw(statement).execute(db)))
        expect(result).toEqual({ ok: false, rules: ['adding-column-with-constraint'] })
    })

    it.each([
        `ALTER TABLE study ADD COLUMN "check" text DEFAULT 'check (x)'`,
        `ALTER TABLE study ADD COLUMN org_id uuid REFERENCES org (id) ON DELETE SET DEFAULT`,
        `CREATE TABLE "Note" (id uuid); ALTER TABLE public."Note" ADD COLUMN score bigint CHECK (score >= 0)`,
        `CREATE TABLE Note (id uuid); ALTER TABLE "note" ADD COLUMN score bigint CHECK (score >= 0)`,
        `CREATE TABLE "public"."note" (id uuid); ALTER TABLE note ADD COLUMN score bigint CHECK (score >= 0)`,
    ])('passes a column that needs no scan of an existing table: %s', async (statement) => {
        const result = await lint(async (db) => void (await sql.raw(statement).execute(db)))
        expect(result).toEqual({ ok: true, rules: [] })
    })

    it.each([
        `CREATE TABLE IF NOT EXISTS study (id uuid); CREATE INDEX study_title_idx ON study (title)`,
        `CREATE TABLE IF NOT EXISTS "study" (id uuid); ALTER TABLE study ADD COLUMN score bigint CHECK (score >= 0)`,
        `create unlogged table if not exists study as select 1 as id`,
    ])('fails on a table that can already exist: %s', async (statement) => {
        const result = await lint(async (db) => void (await sql.raw(statement).execute(db)))
        expect(result).toEqual({ ok: false, rules: ['create-table-if-not-exists'] })
    })

    it('fails on createTable().ifNotExists()', async () => {
        const result = await lint((db) =>
            db.schema.createTable('study').ifNotExists().addColumn('id', 'uuid').execute(),
        )
        expect(result).toEqual({ ok: false, rules: ['create-table-if-not-exists'] })
    })

    it('ignores the word truncate outside of a statement', async () => {
        const result = await lint(async (db) => {
            await sql`-- truncate study
                UPDATE study SET title = '; truncate study' WHERE title = 'truncate'`.execute(db)
        })
        expect(result).toEqual({ ok: true, rules: [] })
    })

    it('does not honor ignore comments in the SQL', async () => {
        const result = await lint(async (db) => {
            await sql`-- squawk-ignore-file
                -- squawk-ignore ban-drop-column
                ALTER TABLE study DROP COLUMN note`.execute(db)
        })
        expect(result).toEqual({ ok: false, rules: ['ban-drop-column'] })
    })

    it('reports the migration that a finding belongs to', () => {
        const findings = runSquawk(
            new Map([
                ['1_first', ['ALTER TABLE study ADD COLUMN note text']],
                ['2_second', ['ALTER TABLE study DROP COLUMN note']],
                ['3_empty', []],
            ]),
        )
        expect(findings.filter((f) => f.rule_name === 'ban-drop-column').map((f) => f.file)).toEqual(['2_second'])
    })

    it('lints all migrations as the one transaction that the migrator runs', () => {
        const rulesByFile = (migrations: [string, string[]][]) =>
            evaluateFindings({ findings: runSquawk(new Map(migrations)), hasContractLabel: false }).blocking.map(
                ({ file, rule_name }: SquawkFinding) => [file, rule_name],
            )

        expect(
            rulesByFile([
                ['1_add', [`ALTER TABLE study ADD CONSTRAINT title_ck CHECK (title <> '') NOT VALID`]],
                ['2_validate', ['ALTER TABLE study VALIDATE CONSTRAINT title_ck']],
            ]),
        ).toEqual([['2_validate', 'constraint-missing-not-valid']])
        expect(
            rulesByFile([
                ['1_create', ['CREATE TABLE note (id uuid PRIMARY KEY, title text)']],
                ['2_index', ['CREATE INDEX note_title_idx ON note (title)']],
            ]),
        ).toEqual([])
    })

    it('returns nothing when no migration ran SQL', () => {
        expect(runSquawk(new Map([['1_empty', []]]))).toEqual([])
    })
})

describe('toSqlFile', () => {
    it('ends every statement once, also after a trailing comment', () => {
        expect(toSqlFile(['SELECT 1;', 'SELECT 2 -- two'])).toBe('SELECT 1\n;\nSELECT 2 -- two\n;\n')
    })
})
