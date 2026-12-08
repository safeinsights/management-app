import { CompiledQuery } from 'kysely'
import {
    db,
    describe,
    expect,
    faker,
    insertTestOrg,
    insertTestStudyJobData,
    insertTestStudyOnly,
    insertTestUser,
    it,
    mockSessionWithTestData,
} from '../../tests/unit.helpers'
// Relative: this folder's own tsconfig has no @/ alias.
import { audienceForDocument, editorUserIds, markStudyOpenedByEditors } from './study-visit.ts'
import type { ParsedDocumentName } from './auth.ts'

// The editor service talks to Postgres through a bare pg-style query; run it on the test database.
const pgQuery = {
    async query<T>(text: string, values?: unknown[]) {
        const result = await db.executeQuery<T>(CompiledQuery.raw(text, values))
        return { rows: result.rows, rowCount: Number(result.numAffectedRows ?? 0) }
    },
}

const openedAt = async (studyId: string, userId: string) =>
    (
        await db
            .selectFrom('studyLastOpened')
            .select('openedAt')
            .where('studyId', '=', studyId)
            .where('userId', '=', userId)
            .executeTakeFirst()
    )?.openedAt

describe('editorUserIds', () => {
    it('collects each connected user once and skips contexts without a user', () => {
        const author = { user: { id: 'a', clerkId: 'ca' }, studyId: 's' }
        const viewer = { user: { id: 'b', clerkId: 'cb' }, studyId: 's' }

        expect(editorUserIds([author, viewer, author, {}, undefined])).toEqual(['a', 'b'])
    })
})

describe('markStudyOpenedByEditors', () => {
    it('stamps an edit stored after its author left as seen by that author only', async () => {
        const { org, user: author } = await mockSessionWithTestData({ orgType: 'lab' })
        const { user: coAuthor } = await insertTestUser({ org })
        const { study } = await insertTestStudyJobData({ org, researcherId: author.id })

        await markStudyOpenedByEditors(study.id, [author.id], 'researcher', pgQuery)

        expect(await openedAt(study.id, author.id)).toBeInstanceOf(Date)
        expect(await openedAt(study.id, coAuthor.id)).toBeUndefined()
    })

    it('never moves an existing stamp back', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id })
        const later = new Date(Date.now() + 60 * 60 * 1000)
        await db
            .insertInto('studyLastOpened')
            .values({ studyId: study.id, userId: user.id, orgId: org.id, openedAt: later })
            .execute()

        await markStudyOpenedByEditors(study.id, [user.id], 'researcher', pgQuery)

        expect(await openedAt(study.id, user.id)).toEqual(later)
    })

    it("stamps the Data Partner's org for a reviewer document and leaves the lab side alone", async () => {
        const lab = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
        const enclave = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
        const { user } = await insertTestUser({ org: lab })
        const { study } = await insertTestStudyOnly({ org: enclave, submittedByOrg: lab, researcherId: user.id })

        await markStudyOpenedByEditors(study.id, [user.id], 'reviewer', pgQuery)

        const rows = await db.selectFrom('studyLastOpened').select('orgId').where('studyId', '=', study.id).execute()
        expect(rows).toEqual([{ orgId: enclave.id }])
    })
})

describe('audienceForDocument', () => {
    const studyId = '00000000-0000-4000-8000-000000000001'
    const jobId = '00000000-0000-4000-8000-000000000002'

    it.each<[ParsedDocumentName, 'researcher' | 'reviewer' | null]>([
        [{ kind: 'review-feedback', studyId, version: 1 }, 'reviewer'],
        [{ kind: 'code-review-feedback', jobId }, 'reviewer'],
        [{ kind: 'outputs-review-feedback', jobId }, 'reviewer'],
        [{ kind: 'proposal-fields', studyId }, 'researcher'],
        [{ kind: 'proposal-text', studyId, slug: 'research-questions' }, 'researcher'],
        [{ kind: 'proposal-resubmission-note', studyId, version: 2 }, 'researcher'],
        [{ kind: 'code-submission', studyId }, 'researcher'],
        [{ kind: 'study-events', studyId }, null],
    ])('maps %o to %s', (parsed, audience) => {
        expect(audienceForDocument(parsed)).toBe(audience)
    })
})
