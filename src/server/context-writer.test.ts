import { beforeEach, describe, expect, test } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { db, mockSessionWithTestData } from '@/tests/unit.helpers'
import { studyFileStore } from '@/server/workspace-files'
import { writeAgentContext } from './context-writer'

const sha256 = (content: string) => createHash('sha256').update(content).digest('hex')

const seedContext = async (name: 'SYSTEM' | 'PYTHON', content: string) => {
    await db.deleteFrom('agentContext').where('name', '=', name).where('orgId', 'is', null).execute()
    await db.insertInto('agentContext').values({ name, content, orgId: null }).execute()
}

describe('writeAgentContext', () => {
    const pastDate = new Date('2024-01-01T00:00:00.000Z')
    let orgId: string
    // Study files are keyed by study, so a fresh id per test keeps them apart without cleanup.
    let studyId: string

    beforeEach(async () => {
        const { org } = await mockSessionWithTestData()
        orgId = org.id
        studyId = randomUUID()
        await db.deleteFrom('agentContext').execute()
        await seedContext('SYSTEM', 'system context')
        await seedContext('PYTHON', 'python context')
    })

    const write = (date = pastDate) => writeAgentContext({ studyId, language: 'PYTHON', orgId, pastDate: date })
    const read = async (name: string) => (await (await studyFileStore()).read(studyId, name))?.toString('utf-8')
    const writeFile = async (name: string, content: string) => (await studyFileStore()).write(studyId, name, content)
    const mtimeOf = async (name: string) =>
        (await (await studyFileStore()).list(studyId)).find((file) => file.name === name)?.mtime.getTime()
    const expectedContent = 'system context\npython context\nNo data sources provided'

    test('writes CLAUDE.md and a hash sentinel when none exists, backdating the mtime', async () => {
        await write()

        expect(await read('CLAUDE.md')).toBe(expectedContent)
        expect((await read('.claude-context-hash'))?.trim()).toBe(sha256(expectedContent))
        expect(await mtimeOf('CLAUDE.md')).toBe(pastDate.getTime())
    })

    test('refreshes an untouched CLAUDE.md when DB context changes', async () => {
        await write()

        await seedContext('SYSTEM', 'updated system context')
        await write()

        const refreshed = 'updated system context\npython context\nNo data sources provided'
        expect(await read('CLAUDE.md')).toBe(refreshed)
        expect((await read('.claude-context-hash'))?.trim()).toBe(sha256(refreshed))
    })

    test('preserves a CLAUDE.md the user manually edited', async () => {
        await write()

        const userEdited = 'my own notes'
        await writeFile('CLAUDE.md', userEdited)

        await seedContext('SYSTEM', 'updated system context')
        await write()

        expect(await read('CLAUDE.md')).toBe(userEdited)
    })

    test('preserves a pre-existing CLAUDE.md that has no sentinel', async () => {
        const preExisting = 'legacy context from before the sentinel existed'
        await writeFile('CLAUDE.md', preExisting)

        await write()

        expect(await read('CLAUDE.md')).toBe(preExisting)
        expect(await read('.claude-context-hash')).toBeUndefined()
    })

    test('does not rewrite when content is unchanged', async () => {
        await write()
        const firstMtime = await mtimeOf('CLAUDE.md')

        await write(new Date('2024-02-02T00:00:00.000Z'))

        expect(await mtimeOf('CLAUDE.md')).toBe(firstMtime)
    })
})
