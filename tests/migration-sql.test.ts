import {
    CamelCasePlugin,
    DummyDriver,
    Kysely,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
    sql,
} from 'kysely'
import type { Migration } from 'kysely/migration'
import { describe, expect, it } from '@/tests/unit.helpers'
import { evaluateFindings } from './migration-checks.mjs'
import { createSqlRecorder, runSquawk, toSqlFile, type SquawkFinding } from './migration-sql'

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
        ['syntax-error', async (db) => void (await sql`ALTER TABEL study`.execute(db))],
    ])('fails on %s', async (rule, up) => {
        const { ok, rules } = await lint(up)
        expect(ok).toBe(false)
        expect(rules).toContain(rule)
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

    it('returns nothing when no migration ran SQL', () => {
        expect(runSquawk(new Map([['1_empty', []]]))).toEqual([])
    })
})

describe('toSqlFile', () => {
    it('ends every statement once, also after a trailing comment', () => {
        expect(toSqlFile(['SELECT 1;', 'SELECT 2 -- two'])).toBe('SELECT 1\n;\nSELECT 2 -- two\n;\n')
    })
})
