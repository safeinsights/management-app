import { describe, expect, it } from 'vitest'
import { actionResult, db, insertTestCodeEnv, insertTestStudyOnly, mockSessionWithTestData } from '@/tests/unit.helpers'
import { storeS3File } from '@/server/aws'
import { pathForStarterCode } from '@/lib/paths'
import { s3Available } from '@/tests/s3.helpers'
import { studyFileStore } from '@/server/workspace-files'
import { ensureStarterCodePreloadAction } from './workspaces.actions'

/**
 * OTTER-693: the Data Partner's template has to reach the workspace before anyone launches an IDE,
 * so the Submit code page opens on a starred template row rather than the empty state.
 */
describe('ensureStarterCodePreloadAction', () => {
    const asStream = (content: string): ReadableStream =>
        new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode(content))
                controller.close()
            },
        })

    const preloadFor = async (
        language: 'R' | 'PYTHON',
        starterNames: string[],
        seedWorkspace?: (studyId: string) => Promise<void>,
    ) => {
        const { org, user } = await mockSessionWithTestData()
        const codeEnv = await insertTestCodeEnv({ orgId: org.id, language, starterCodeFileNames: starterNames })
        for (const fileName of starterNames) {
            await storeS3File(
                { orgSlug: org.slug },
                asStream(`# ${fileName}`),
                pathForStarterCode({ orgSlug: org.slug, codeEnvId: codeEnv.id, fileName }),
            )
        }

        const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
        // The code env is joined on study.language, which insertTestStudyOnly does not take.
        await db.updateTable('study').set({ language }).where('id', '=', study.id).execute()
        await seedWorkspace?.(study.id)

        return { study, result: await ensureStarterCodePreloadAction({ studyId: study.id }) }
    }

    const readFile = async (studyId: string, name: string) =>
        (await (await studyFileStore()).read(studyId, name))?.toString('utf8')

    const fileNames = async (studyId: string) =>
        (await (await studyFileStore()).list(studyId)).map((file) => file.name).sort()

    const mainCodeFileName = async (studyId: string) =>
        (await db.selectFrom('study').select('mainCodeFileName').where('id', '=', studyId).executeTakeFirstOrThrow())
            .mainCodeFileName

    const roundJobCount = async (studyId: string) =>
        (await db.selectFrom('studyJob').select('id').where('studyId', '=', studyId).execute()).length

    it.skipIf(!s3Available)('copies the first starter file in under its uploaded name and stars it', async () => {
        const { study } = await preloadFor('R', ['setup.R'])

        expect(await readFile(study.id, 'setup.R')).toContain('setup.R')
        expect(await mainCodeFileName(study.id)).toBe('setup.R')
        // A round job reads as "Code draft"; only a launch or an upload may open one (OTTER-698).
        expect(await roundJobCount(study.id)).toBe(0)
    })

    // OTTER-1106: the first file used to be renamed Main.R, which a later Main.R then overwrote.
    it.skipIf(!s3Available)('keeps every starter file under its uploaded name', async () => {
        const { study } = await preloadFor('R', ['stub.R', 'Main.R'])

        expect(await readFile(study.id, 'stub.R')).toContain('stub.R')
        expect(await readFile(study.id, 'Main.R')).toContain('Main.R')
        expect(await fileNames(study.id)).toEqual(['Main.R', 'stub.R'])
        expect(await mainCodeFileName(study.id)).toBe('stub.R')
    })

    // Repeat page loads must not clobber what is already in the workspace.
    it.skipIf(!s3Available)('does not copy over a workspace that already has files', async () => {
        const { study } = await preloadFor('R', ['main.r'])
        await (await studyFileStore()).write(study.id, 'main.r', 'researcher edits')

        expect(actionResult(await ensureStarterCodePreloadAction({ studyId: study.id }))).toEqual({ preloaded: false })

        expect(await readFile(study.id, 'main.r')).toBe('researcher edits')
    })

    // OTTER-1126: the IDE assistant's context file is not study code, so it must not block the copy.
    it.skipIf(!s3Available)('copies the template into a workspace that holds only CLAUDE.md', async () => {
        const { study, result } = await preloadFor('R', ['main.r'], async (studyId) => {
            await (await studyFileStore()).write(studyId, 'CLAUDE.md', '# assistant context')
        })

        expect(actionResult(result)).toEqual({ preloaded: true })
        expect(await readFile(study.id, 'main.r')).toContain('main.r')
        expect(await readFile(study.id, 'CLAUDE.md')).toBe('# assistant context')
    })

    // The star is the researcher's once they have moved it; a later page load must leave it alone.
    it.skipIf(!s3Available)('does not reset a main file the researcher has chosen', async () => {
        const { study } = await preloadFor('R', ['main.r'])
        await db.updateTable('study').set({ mainCodeFileName: 'mine.R' }).where('id', '=', study.id).execute()

        actionResult(await ensureStarterCodePreloadAction({ studyId: study.id }))

        expect(await mainCodeFileName(study.id)).toBe('mine.R')
    })

    it('does nothing for a study whose org has no code environment', async () => {
        const { org, user } = await mockSessionWithTestData()
        const { study } = await insertTestStudyOnly({ org, researcherId: user.id })

        expect(actionResult(await ensureStarterCodePreloadAction({ studyId: study.id }))).toEqual({ preloaded: false })
        expect(await mainCodeFileName(study.id)).toBeNull()
    })

    it('opens no round job when there is nothing to copy', async () => {
        const { org, user } = await mockSessionWithTestData()
        const { study } = await insertTestStudyOnly({ org, researcherId: user.id })

        actionResult(await ensureStarterCodePreloadAction({ studyId: study.id }))

        expect(await roundJobCount(study.id)).toBe(0)
    })
})
