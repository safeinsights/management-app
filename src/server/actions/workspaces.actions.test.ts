import {
    mockSessionWithTestData,
    actionResult,
    createTestProposalDraft,
    insertTestBaselineJob,
    insertTestJobStatus,
    insertTestJobStatuses,
    insertTestOrg,
    insertTestStudyJobData,
    insertTestCodeEnv,
    insertTestStudyOnly,
    insertTestUser,
    isUnreadOnOrgDashboard,
    mockClerkSession,
    stampStudyOpened,
    studyOpenedAt,
    db,
} from '@/tests/unit.helpers'
import { describe, expect, test, beforeEach, vi } from 'vitest'
import { pathForStarterCode } from '@/lib/paths'
import {
    MAX_STUDY_FILE_COUNT,
    MAX_STUDY_FILE_COUNT_TEXT,
    MAX_STUDY_FILES_BYTES,
    MAX_STUDY_FILES_TEXT,
    MAX_UPLOAD_FILE_BYTES,
} from '@/lib/types'
import type { StudyJobStatus } from '@/database/types'
import { studyFileStore } from '@/server/workspace-files'

// Echo the key back so a test can assert which S3 key gets signed.
vi.mock(import('@/server/aws'), async (importOriginal) => {
    const actual = await importOriginal()
    return {
        ...actual,
        signedUrlForFile: vi.fn(async (key: string) => `https://signed.example/${key}`),
    }
})

const writeFiles = async (studyId: string, files: Record<string, string>) => {
    const store = await studyFileStore()
    await Promise.all(Object.entries(files).map(([name, content]) => store.write(studyId, name, content)))
}

const readFile = async (studyId: string, name: string) =>
    (await (await studyFileStore()).read(studyId, name))?.toString('utf8') ?? null

describe('Workspace Actions', () => {
    // A launch needs the MicroVM stack, which only deployed environments have. Its study files stay
    // in the app bucket here, so the store the actions use and the one the tests read agree.
    const mockMicrovm = () => {
        vi.doMock('@/server/microvm/config', () => ({
            getMicrovmConfig: async () => ({ workspacesBucket: process.env.BUCKET_NAME }),
        }))
        vi.doMock(import('@/server/microvm/workspaces'), async (importOriginal) => ({
            ...(await importOriginal()),
            ensureMicrovm: vi.fn(async () => ({ microvmId: 'vm-test' })),
            getMicrovmLaunchStatus: vi.fn(async () => ({ url: 'https://ide.test/', failed: false, reason: 'RUNNING' })),
        }))
    }

    beforeEach(() => {
        vi.resetModules()
        vi.doUnmock('@/server/microvm/config')
        vi.doUnmock('@/server/microvm/workspaces')
    })

    test('listWorkspaceFilesAction gracefully handles a study with no files', async () => {
        const { org, user } = await mockSessionWithTestData()
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

        const { listWorkspaceFilesAction } = await import('./workspaces.actions')

        const result = actionResult(await listWorkspaceFilesAction({ studyId: study.id }))

        expect(result).toMatchObject({
            files: [],
        })
    })

    test('listWorkspaceFilesAction lists the study files', async () => {
        const { org, user } = await mockSessionWithTestData()
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

        await writeFiles(study.id, { 'main.py': 'print("hello")', 'README.md': '# readme', 'data.csv': '1,2,3' })

        const { listWorkspaceFilesAction } = await import('./workspaces.actions')

        const result = actionResult(await listWorkspaceFilesAction({ studyId: study.id }))

        const fileNames = result.files.map((f: { name: string }) => f.name)
        expect(fileNames).toContain('main.py')
        expect(fileNames).toContain('README.md')
        expect(result.files).toHaveLength(3)
        expect(result.files[0]).toHaveProperty('size')
        expect(result.files[0]).toHaveProperty('mtime')
    })

    test('listWorkspaceFilesAction leaves out the IDE assistant files (OTTER-1126)', async () => {
        const { org, user } = await mockSessionWithTestData()
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

        await writeFiles(study.id, {
            'main.py': 'print("hello")',
            'README.md': '# readme',
            'CLAUDE.md': '# assistant context',
            '.claude-context-hash': 'abc123',
        })

        const { listWorkspaceFilesAction } = await import('./workspaces.actions')

        const result = actionResult(await listWorkspaceFilesAction({ studyId: study.id }))

        expect(result.files.map((f: { name: string }) => f.name).sort()).toEqual(['README.md', 'main.py'])
    })

    describe('listWorkspaceFileActivityAction (OTTER-778)', () => {
        const recordActivity = (
            studyId: string,
            userId: string,
            action: 'UPLOADED' | 'EDITED_IN_IDE',
            createdAt: Date,
        ) =>
            db
                .insertInto('workspaceFileActivity')
                .values({ studyId, fileName: 'main.py', action, userId, createdAt })
                .execute()

        test('returns the activity from before the submission, not edits made since', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                jobStatus: 'CODE-SUBMITTED',
            })
            await recordActivity(study.id, user.id, 'UPLOADED', new Date(Date.now() - 86_400_000))
            await recordActivity(study.id, user.id, 'EDITED_IN_IDE', new Date(Date.now() + 86_400_000))

            const { listWorkspaceFileActivityAction } = await import('./workspaces.actions')
            const result = actionResult(await listWorkspaceFileActivityAction({ studyId: study.id, jobId: job.id }))

            expect(result).toEqual({ 'main.py': expect.objectContaining({ action: 'UPLOADED' }) })
        })

        test('returns nothing for a job from another study', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id, jobStatus: 'CODE-SUBMITTED' })
            const { job: otherJob } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                jobStatus: 'CODE-SUBMITTED',
            })
            await recordActivity(study.id, user.id, 'UPLOADED', new Date(Date.now() - 86_400_000))

            const { listWorkspaceFileActivityAction } = await import('./workspaces.actions')
            const result = actionResult(
                await listWorkspaceFileActivityAction({ studyId: study.id, jobId: otherJob.id }),
            )

            expect(result).toEqual({})
        })
    })

    describe('getStarterCodeInfoAction', () => {
        test('signs the full starter-code key, not the bare file name', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id, language: 'R' })
            const codeEnv = await insertTestCodeEnv({
                orgId: org.id,
                language: 'R',
                starterCodeFileNames: ['main.R'],
            })

            const { getStarterCodeInfoAction } = await import('./workspaces.actions')
            const result = actionResult(await getStarterCodeInfoAction({ studyId: study.id }))

            const expectedKey = pathForStarterCode({ orgSlug: org.slug, codeEnvId: codeEnv.id, fileName: 'main.R' })
            expect(result.starterFiles).toHaveLength(1)
            expect(result.starterFiles[0].name).toBe('main.R')
            expect(result.templateFileName).toBe('main.R')
            expect(result.starterFiles[0].url).toContain(expectedKey)
            // the original bug signed the bare name as the key, which resolves to the bucket root
            expect(result.starterFiles[0].url).not.toBe('https://signed.example/main.R')
        })

        test('returns no starter files when the code env has none', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id, language: 'R' })
            await insertTestCodeEnv({ orgId: org.id, language: 'R', starterCodeFileNames: [] })

            const { getStarterCodeInfoAction } = await import('./workspaces.actions')
            const result = actionResult(await getStarterCodeInfoAction({ studyId: study.id }))

            expect(result.starterFiles).toEqual([])
        })

        // MANAGEMENT-APP-1KD8: the code page loads for a study with no code env, so this must not throw.
        test('returns no starter files when the study has no code env', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id, language: 'R' })

            const { getStarterCodeInfoAction } = await import('./workspaces.actions')
            const result = actionResult(await getStarterCodeInfoAction({ studyId: study.id }))

            expect(result).toEqual({ starterFiles: [], templateFileName: null })
        })
    })

    // OTTER-601: the submit-enable baseline is the last *submission* time, not the round job's
    // createdAt, or relaunching an already-submitted study re-enables Submit with no edits.
    describe('getLastSubmissionInfoAction', () => {
        test('with no submission, falls back to the round job createdAt and no files', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'INITIATED',
            })

            const { getLastSubmissionInfoAction } = await import('./workspaces.actions')
            const result = actionResult(await getLastSubmissionInfoAction({ studyId: study.id }))

            const jobRow = await db
                .selectFrom('studyJob')
                .select('createdAt')
                .where('id', '=', job.id)
                .executeTakeFirstOrThrow()
            expect(result?.createdAt).toBe(jobRow.createdAt.toISOString())
            expect(result?.fileNames).toEqual([])
            expect(result?.mainFileName).toBeNull()
        })

        test('anchors on the CODE-SUBMITTED time and returns the submitted files', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'PENDING-REVIEW',
                jobStatus: 'INITIATED',
            })
            await db
                .insertInto('studyJobFile')
                .values([
                    { studyJobId: job.id, name: 'main.r', path: `p/${job.id}/main.r`, fileType: 'MAIN-CODE' },
                    {
                        studyJobId: job.id,
                        name: 'helper.r',
                        path: `p/${job.id}/helper.r`,
                        fileType: 'SUPPLEMENTAL-CODE',
                    },
                ])
                .execute()
            const submittedAt = new Date('2026-01-01T00:00:00.000Z')
            await insertTestJobStatus(job.id, 'CODE-SUBMITTED', { at: submittedAt })

            const { getLastSubmissionInfoAction } = await import('./workspaces.actions')
            const result = actionResult(await getLastSubmissionInfoAction({ studyId: study.id }))

            expect(result?.createdAt).toBe(submittedAt.toISOString())
            expect(result?.mainFileName).toBe('main.r')
            expect(result?.fileNames.sort()).toEqual(['helper.r', 'main.r'])
        })

        test('leaves CLAUDE.md out of a submission that included it (OTTER-1126)', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'PENDING-REVIEW',
                jobStatus: 'INITIATED',
            })
            await db
                .insertInto('studyJobFile')
                .values([
                    { studyJobId: job.id, name: 'main.r', path: `p/${job.id}/main.r`, fileType: 'MAIN-CODE' },
                    {
                        studyJobId: job.id,
                        name: 'CLAUDE.md',
                        path: `p/${job.id}/CLAUDE.md`,
                        fileType: 'SUPPLEMENTAL-CODE',
                    },
                ])
                .execute()
            await insertTestJobStatus(job.id, 'CODE-SUBMITTED', { at: new Date('2026-01-01T00:00:00.000Z') })

            const { getLastSubmissionInfoAction } = await import('./workspaces.actions')
            const result = actionResult(await getLastSubmissionInfoAction({ studyId: study.id }))

            expect(result?.mainFileName).toBe('main.r')
            expect(result?.fileNames).toEqual(['main.r'])
        })

        test('ignores a newer INITIATED round job and keeps the prior submission as the baseline', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'INITIATED',
            })
            const submittedAt = new Date('2026-01-01T00:00:00.000Z')
            await db
                .insertInto('studyJobFile')
                .values({ studyJobId: job.id, name: 'main.r', path: `p/${job.id}/main.r`, fileType: 'MAIN-CODE' })
                .execute()
            await insertTestJobStatus(job.id, 'CODE-SUBMITTED', { at: submittedAt })
            await insertTestJobStatus(job.id, 'CODE-CHANGES-REQUESTED', { at: submittedAt })

            await insertTestBaselineJob(study.id)

            const { getLastSubmissionInfoAction } = await import('./workspaces.actions')
            const result = actionResult(await getLastSubmissionInfoAction({ studyId: study.id }))

            expect(result?.createdAt).toBe(submittedAt.toISOString())
            expect(result?.fileNames).toEqual(['main.r'])
        })
    })

    describe('launching outside a deployed environment', () => {
        test('refuses the launch and opens no round, since there is no MicroVM stack', async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })

            const { ensureWorkspaceAction, getWorkspaceLaunchStatusAction } = await import('./workspaces.actions')

            expect(await ensureWorkspaceAction({ studyId: study.id })).toMatchObject({
                error: expect.stringMatching(/only in deployed environments/),
            })
            expect(await getWorkspaceLaunchStatusAction({ studyId: study.id })).toHaveProperty('error')
            expect(await db.selectFrom('studyJob').select('id').where('studyId', '=', study.id).execute()).toEqual([])
        })
    })

    // OTTER-602: the OTTER-601 re-anchor is correct only on an empty round; with files present it
    // marks them all stale.
    describe('ensureWorkspaceAction submit-enable baseline (OTTER-602)', () => {
        const jobCreatedAt = async (jobId: string) =>
            (await db.selectFrom('studyJob').select('createdAt').where('id', '=', jobId).executeTakeFirstOrThrow())
                .createdAt

        test('does not advance the round job createdAt when files were already uploaded', async () => {
            mockMicrovm()

            const { org, user } = await mockSessionWithTestData()
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'INITIATED',
            })

            const backdated = new Date(Date.now() - 60_000)
            await db.updateTable('studyJob').set({ createdAt: backdated }).where('id', '=', job.id).execute()

            await writeFiles(study.id, { 'main.py': 'print("hi")' })

            const { ensureWorkspaceAction } = await import('./workspaces.actions')
            actionResult(await ensureWorkspaceAction({ studyId: study.id }))

            expect((await jobCreatedAt(job.id)).getTime()).toBe(backdated.getTime())
        })

        test('still re-anchors createdAt when the round has no files yet', async () => {
            mockMicrovm()

            const { org, user } = await mockSessionWithTestData()
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'INITIATED',
            })

            const backdated = new Date(Date.now() - 60_000)
            await db.updateTable('studyJob').set({ createdAt: backdated }).where('id', '=', job.id).execute()

            const { ensureWorkspaceAction } = await import('./workspaces.actions')
            actionResult(await ensureWorkspaceAction({ studyId: study.id }))

            expect((await jobCreatedAt(job.id)).getTime()).toBeGreaterThan(backdated.getTime())
        })

        test('still re-anchors createdAt when the workspace holds only CLAUDE.md (OTTER-1126)', async () => {
            mockMicrovm()

            const { org, user } = await mockSessionWithTestData()
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'INITIATED',
            })

            const backdated = new Date(Date.now() - 60_000)
            await db.updateTable('studyJob').set({ createdAt: backdated }).where('id', '=', job.id).execute()

            await writeFiles(study.id, { 'CLAUDE.md': '# assistant context' })

            const { ensureWorkspaceAction } = await import('./workspaces.actions')
            actionResult(await ensureWorkspaceAction({ studyId: study.id }))

            expect((await jobCreatedAt(job.id)).getTime()).toBeGreaterThan(backdated.getTime())
        })
    })

    // Spec rows 8 and 9: the round opens, and both badges leave "Proposal approved", at the first
    // launch or upload. The page-load preload must not do it (see starter-code-preload.test.ts).
    describe('code draft trigger (OTTER-698)', () => {
        const pillsFor = async (studyId: string) => {
            const { studyCodeStateFor } = await import('@/server/study-code-gate')
            const { resolvePillId } = await import('@/lib/study-screen')
            const state = (await studyCodeStateFor(db, studyId))!
            return { researcher: resolvePillId('researcher', state), reviewer: resolvePillId('reviewer', state) }
        }

        const approvedStudyWithoutJob = async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            expect(await pillsFor(study.id)).toEqual({ researcher: 'proposal-approved', reviewer: 'proposal-approved' })
            return { study }
        }

        test('launching the IDE opens the round', async () => {
            mockMicrovm()
            const { study } = await approvedStudyWithoutJob()

            const { ensureWorkspaceAction } = await import('@/server/actions/workspaces.actions')
            actionResult(await ensureWorkspaceAction({ studyId: study.id }))

            expect(await pillsFor(study.id)).toEqual({ researcher: 'code-draft', reviewer: 'code-awaiting' })
        })

        // OTTER-937: opening the round moves the launcher's badge, so that launch counts as the visit.
        test('a launch that opens the round leaves it read for the launcher, a relaunch stamps nothing', async () => {
            mockMicrovm()
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const earlier = new Date(Date.now() - 60 * 60 * 1000)
            await stampStudyOpened(study.id, [user.id], earlier)

            const { ensureWorkspaceAction } = await import('@/server/actions/workspaces.actions')
            actionResult(await ensureWorkspaceAction({ studyId: study.id }))
            expect(await isUnreadOnOrgDashboard(org.slug, study.id, 'researcher')).toBe(false)

            await stampStudyOpened(study.id, [user.id], earlier)
            actionResult(await ensureWorkspaceAction({ studyId: study.id }))
            expect(await studyOpenedAt(study.id, user.id, 'researcher')).toEqual(earlier)
        })

        test('uploading a code file opens the round', async () => {
            const { study } = await approvedStudyWithoutJob()

            const { uploadWorkspaceFileAction } = await import('@/server/actions/workspace-files.actions')
            actionResult(
                await uploadWorkspaceFileAction({
                    studyId: study.id,
                    file: new File(['print(1)'], 'analysis.r', { type: 'text/plain' }),
                }),
            )

            expect(await pillsFor(study.id)).toEqual({ researcher: 'code-draft', reviewer: 'code-awaiting' })
        })
    })

    describe('explore example data on a draft', () => {
        const studyAt = async (status: 'DRAFT' | 'PENDING-REVIEW') => {
            const { org, user } = await mockSessionWithTestData()
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id, status })
            return study
        }

        const jobCount = async (studyId: string) =>
            (await db.selectFrom('studyJob').select('id').where('studyId', '=', studyId).execute()).length

        test('a draft launches the IDE, which opens its round job', async () => {
            mockMicrovm()
            const study = await studyAt('DRAFT')

            const { ensureWorkspaceAction } = await import('@/server/actions/workspaces.actions')
            actionResult(await ensureWorkspaceAction({ studyId: study.id }))

            expect(await jobCount(study.id)).toBe(1)
        })

        test('a draft cannot upload, so nothing reaches its workspace or its activity', async () => {
            const study = await studyAt('DRAFT')

            const { uploadWorkspaceFileAction } = await import('@/server/actions/workspace-files.actions')
            const result = await uploadWorkspaceFileAction({
                studyId: study.id,
                file: new File(['print(1)'], 'analysis.r', { type: 'text/plain' }),
            })

            expect(result).toHaveProperty('error.files', 'can only be uploaded once the proposal is approved')
            expect(await jobCount(study.id)).toBe(0)
            const activity = await db
                .selectFrom('workspaceFileActivity')
                .select('id')
                .where('studyId', '=', study.id)
                .execute()
            expect(activity).toHaveLength(0)
            expect(await readFile(study.id, 'analysis.r')).toBeNull()
        })

        test('a submitted proposal can no longer launch the IDE', async () => {
            mockMicrovm()
            const study = await studyAt('PENDING-REVIEW')

            const { ensureWorkspaceAction } = await import('@/server/actions/workspaces.actions')
            expect(await ensureWorkspaceAction({ studyId: study.id })).toHaveProperty('error')
            expect(await jobCount(study.id)).toBe(0)
        })
    })

    // OTTER-719: the `load IDE` grant used to be unconditioned, so any lab member could read or
    // overwrite another lab's in-progress code. These exercise the RPC endpoints themselves.
    describe('server-owned file rules (OTTER-693)', () => {
        const approvedStudy = async () => {
            const { org, user } = await mockSessionWithTestData()
            const { study } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'INITIATED',
            })
            return { study, user, org }
        }

        // The dropzone filters these client-side, so without the action's own schema a caller
        // reaching past the UI could write anything under next.config's body cap.
        test('refuses an upload over the size limit', async () => {
            const { study } = await approvedStudy()

            const { uploadWorkspaceFileAction } = await import('./workspace-files.actions')
            const tooBig = new File(['x'.repeat(MAX_UPLOAD_FILE_BYTES + 1)], 'big.r', { type: 'text/plain' })

            expect('error' in (await uploadWorkspaceFileAction({ studyId: study.id, file: tooBig }))).toBe(true)
        })

        test('refuses an upload with an unaccepted extension', async () => {
            const { study } = await approvedStudy()

            const { uploadWorkspaceFileAction } = await import('./workspace-files.actions')
            const wrongType = new File(['whatever'], 'notes.exe', { type: 'application/octet-stream' })

            expect('error' in (await uploadWorkspaceFileAction({ studyId: study.id, file: wrongType }))).toBe(true)
        })

        // Every IDE launch downloads all of a study's files, so the study as a whole has a cap too.
        test('refuses an upload that takes the study over its total, and counts a replaced file once', async () => {
            const { study } = await approvedStudy()
            const threeMb = 'x'.repeat(MAX_UPLOAD_FILE_BYTES)
            const rest = 'x'.repeat(MAX_STUDY_FILES_BYTES - 3 * MAX_UPLOAD_FILE_BYTES - 100)
            await writeFiles(study.id, { 'a.csv': threeMb, 'b.csv': threeMb, 'c.csv': threeMb, 'd.r': rest })

            const { uploadWorkspaceFileAction } = await import('./workspace-files.actions')
            const tooMuch = new File(['x'.repeat(101)], 'more.r', { type: 'text/plain' })
            const refused = await uploadWorkspaceFileAction({ studyId: study.id, file: tooMuch })
            expect(refused).toEqual({ error: expect.stringContaining(MAX_STUDY_FILES_TEXT) })
            expect(await readFile(study.id, 'more.r')).toBeNull()

            const replacement = new File(['y'.repeat(MAX_UPLOAD_FILE_BYTES)], 'a.csv', { type: 'text/csv' })
            actionResult(await uploadWorkspaceFileAction({ studyId: study.id, file: replacement }))
            expect((await readFile(study.id, 'a.csv'))?.startsWith('y')).toBe(true)
        })

        test('refuses an eleventh file, and still replaces one of the ten', async () => {
            const { study } = await approvedStudy()
            const names = Array.from({ length: MAX_STUDY_FILE_COUNT }, (_, i) => `f${i}.r`)
            await writeFiles(study.id, Object.fromEntries(names.map((name) => [name, 'x'])))

            const { uploadWorkspaceFileAction } = await import('./workspace-files.actions')
            const eleventh = new File(['x'], 'more.r', { type: 'text/plain' })
            const refused = await uploadWorkspaceFileAction({ studyId: study.id, file: eleventh })
            expect(refused).toEqual({ error: expect.stringContaining(MAX_STUDY_FILE_COUNT_TEXT) })

            const replacement = new File(['y'], 'f0.r', { type: 'text/plain' })
            actionResult(await uploadWorkspaceFileAction({ studyId: study.id, file: replacement }))
        })

        // /code disables the button but /resubmit's table does not, so the rule has to live here or
        // the column ends up naming a file that no longer exists.
        test('refuses to delete the study main file, and deletes any other', async () => {
            const { study } = await approvedStudy()

            await writeFiles(study.id, { 'main.r': 'print(1)', 'helper.r': 'print(2)' })

            const { setMainCodeFileAction } = await import('./workspace-files.actions')
            await setMainCodeFileAction({ studyId: study.id, fileName: 'main.r' })

            const { deleteWorkspaceFileAction } = await import('./workspace-files.actions')
            expect('error' in (await deleteWorkspaceFileAction({ studyId: study.id, fileName: 'main.r' }))).toBe(true)
            expect(await readFile(study.id, 'main.r')).toBe('print(1)')

            actionResult(await deleteWorkspaceFileAction({ studyId: study.id, fileName: 'helper.r' }))
            expect(await readFile(study.id, 'helper.r')).toBeNull()
        })

        // OTTER-1126: a tab loaded before CLAUDE.md was hidden still offers its row.
        test('refuses to star, read, edit or delete CLAUDE.md', async () => {
            const { study } = await approvedStudy()
            await writeFiles(study.id, { 'CLAUDE.md': '# assistant context' })

            const {
                setMainCodeFileAction,
                readWorkspaceFileAction,
                recordWorkspaceFileEditAction,
                deleteWorkspaceFileAction,
            } = await import('./workspace-files.actions')
            const fileName = 'CLAUDE.md'
            const before = await db
                .selectFrom('study')
                .select('mainCodeFileName')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()

            for (const call of [
                setMainCodeFileAction,
                readWorkspaceFileAction,
                recordWorkspaceFileEditAction,
                deleteWorkspaceFileAction,
            ]) {
                expect((await call({ studyId: study.id, fileName })) ?? {}).toHaveProperty('error')
            }

            expect(await readFile(study.id, 'CLAUDE.md')).toBe('# assistant context')
            const after = await db
                .selectFrom('study')
                .select('mainCodeFileName')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(after.mainCodeFileName).toBe(before.mainCodeFileName)
            const activity = await db
                .selectFrom('workspaceFileActivity')
                .select('id')
                .where('studyId', '=', study.id)
                .where('fileName', '=', fileName)
                .execute()
            expect(activity).toHaveLength(0)
        })

        test('stamps the lab edit time on upload, set-main and delete without touching last_updated_at', async () => {
            const { study } = await approvedStudy()
            await writeFiles(study.id, { 'helper.r': 'print(2)' })

            const stamps = () =>
                db
                    .selectFrom('study')
                    .select(['labEditedAt', 'lastUpdatedAt'])
                    .where('id', '=', study.id)
                    .executeTakeFirstOrThrow()
            const clearStamp = () =>
                db.updateTable('study').set({ labEditedAt: null }).where('id', '=', study.id).execute()
            const before = await stamps()

            const { uploadWorkspaceFileAction, setMainCodeFileAction, deleteWorkspaceFileAction } =
                await import('./workspace-files.actions')
            const saves = [
                () =>
                    uploadWorkspaceFileAction({
                        studyId: study.id,
                        file: new File(['print(1)'], 'main.r', { type: 'text/plain' }),
                    }),
                () => setMainCodeFileAction({ studyId: study.id, fileName: 'main.r' }),
                () => deleteWorkspaceFileAction({ studyId: study.id, fileName: 'helper.r' }),
            ]
            for (const save of saves) {
                await clearStamp()
                actionResult(await save())
                const after = await stamps()
                expect(after.labEditedAt).not.toBeNull()
                expect(after.lastUpdatedAt).toEqual(before.lastUpdatedAt)
            }
        })

        // Every researcher with IDE access shares the study's one MicroVM.
        test('lets a teammate in the same lab launch the same IDE', async () => {
            mockMicrovm()

            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const { ensureWorkspaceAction } = await import('./workspaces.actions')
            actionResult(await ensureWorkspaceAction({ studyId: study.id }))

            const { user: teammate } = await insertTestUser({ org })
            mockClerkSession({
                clerkUserId: teammate.clerkId,
                orgSlug: org.slug,
                userId: teammate.id,
                orgId: org.id,
                orgType: 'lab',
            })
            expect(actionResult(await ensureWorkspaceAction({ studyId: study.id }))).toMatchObject({
                workspace: { id: 'vm-test' },
            })
        })
    })

    // OTTER-693: 'load IDE' is org-scoped and says nothing about where the study is in its
    // lifecycle, so a submitted round was mutable through every one of these endpoints.
    describe('code round lifecycle gate (OTTER-693)', () => {
        const studyAtJobStatus = async (statuses: StudyJobStatus[]) => {
            const { org, user } = await mockSessionWithTestData()
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: statuses[0],
            })
            await insertTestJobStatuses(job.id, statuses.slice(1))

            await writeFiles(study.id, { 'main.r': 'print(1)', 'helper.r': 'print(2)' })

            return { study, user, org }
        }

        const mutations = async (studyId: string) => {
            const {
                uploadWorkspaceFileAction,
                setMainCodeFileAction,
                deleteWorkspaceFileAction,
                recordWorkspaceFileEditAction,
            } = await import('./workspace-files.actions')
            const { ensureWorkspaceAction, getWorkspaceLaunchStatusAction } = await import('./workspaces.actions')
            return {
                upload: () =>
                    uploadWorkspaceFileAction({
                        studyId,
                        file: new File(['print(3)'], 'added.r', { type: 'text/plain' }),
                    }),
                // main.r, so the later delete of helper.r is not refused by the main-file rule.
                setMain: () => setMainCodeFileAction({ studyId, fileName: 'main.r' }),
                remove: () => deleteWorkspaceFileAction({ studyId, fileName: 'helper.r' }),
                recordEdit: () => recordWorkspaceFileEditAction({ studyId, fileName: 'helper.r' }),
                launch: () => ensureWorkspaceAction({ studyId }),
                // Hands out the IDE url, so a MicroVM still live after Submit cannot be reopened.
                launchUrl: () => getWorkspaceLaunchStatusAction({ studyId }),
            }
        }

        const mainFileName = (studyId: string) =>
            db
                .selectFrom('study')
                .select('mainCodeFileName')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
                .then((r) => r.mainCodeFileName)

        test('refuses every file mutation once the round is submitted', async () => {
            mockMicrovm()
            const { study } = await studyAtJobStatus(['CODE-SUBMITTED'])

            const m = await mutations(study.id)
            for (const call of [m.upload, m.setMain, m.remove, m.recordEdit, m.launch, m.launchUrl]) {
                expect((await call()) ?? {}).toHaveProperty('error')
            }

            // The refusals have to leave the workspace exactly as the reviewer sees it.
            expect(await mainFileName(study.id)).toBeNull()
            expect(await readFile(study.id, 'helper.r')).toBe('print(2)')
            expect(await readFile(study.id, 'added.r')).toBeNull()
        })

        test('refuses every file mutation once the code is approved', async () => {
            mockMicrovm()
            const { study } = await studyAtJobStatus(['CODE-SUBMITTED', 'CODE-APPROVED'])

            const m = await mutations(study.id)
            for (const call of [m.upload, m.setMain, m.remove, m.recordEdit, m.launch, m.launchUrl]) {
                expect((await call()) ?? {}).toHaveProperty('error')
            }
        })

        // The regression that would break /resubmit: it writes through these same actions.
        test('still allows every file mutation after a change request', async () => {
            mockMicrovm()
            const { study } = await studyAtJobStatus(['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED'])

            const m = await mutations(study.id)
            for (const call of [m.upload, m.setMain, m.recordEdit, m.launch, m.launchUrl, m.remove]) {
                // recordWorkspaceFileEditAction resolves void on success, so a missing result is
                // itself a pass; only an `error` key means the gate refused.
                expect((await call()) ?? {}).not.toHaveProperty('error')
            }

            expect(await mainFileName(study.id)).toBe('main.r')
        })

        test('preload does nothing and opens no round job once the round is submitted', async () => {
            const { study } = await studyAtJobStatus(['CODE-SUBMITTED'])
            const jobsBefore = await db.selectFrom('studyJob').select('id').where('studyId', '=', study.id).execute()

            const { ensureStarterCodePreloadAction } = await import('./workspaces.actions')
            expect(actionResult(await ensureStarterCodePreloadAction({ studyId: study.id }))).toEqual({
                preloaded: false,
            })

            const jobsAfter = await db.selectFrom('studyJob').select('id').where('studyId', '=', study.id).execute()
            expect(jobsAfter).toHaveLength(jobsBefore.length)
        })
    })

    describe('cross-lab workspace access', () => {
        const setupOtherLabStudy = async () => {
            const { studyId } = await createTestProposalDraft({ enclaveSlug: 'otter719-enclave' })

            // orgType defaults to 'enclave' and the rule under test applies to lab members only.
            const otherLab = await insertTestOrg({ slug: 'otter719-other-lab', type: 'lab' })
            const { user: intruder } = await insertTestUser({ org: otherLab })
            mockClerkSession({
                clerkUserId: intruder.clerkId,
                orgSlug: otherLab.slug,
                userId: intruder.id,
                orgId: otherLab.id,
                orgType: 'lab',
            })

            // vi.resetModules() in beforeEach means the dynamically-imported action binds a fresh
            // logger a spy would not cover; the denial messages in stderr are deliberate.
            return { studyId }
        }

        const expectDenied = (result: unknown) =>
            expect(result).toMatchObject({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })

        test('a lab member cannot list another lab study workspace files', async () => {
            const { studyId } = await setupOtherLabStudy()

            const { listWorkspaceFilesAction } = await import('./workspaces.actions')

            expectDenied(await listWorkspaceFilesAction({ studyId }))
        })

        test('a lab member cannot read or delete another lab study workspace files', async () => {
            const { studyId } = await setupOtherLabStudy()

            await writeFiles(studyId, { 'main.r': 'print("secret")' })

            const { readWorkspaceFileAction, deleteWorkspaceFileAction } = await import('./workspace-files.actions')

            expectDenied(await readWorkspaceFileAction({ studyId, fileName: 'main.r' }))
            expectDenied(await deleteWorkspaceFileAction({ studyId, fileName: 'main.r' }))

            expect(await readFile(studyId, 'main.r')).toBe('print("secret")')
        })

        test('a lab member cannot launch a workspace for another lab study', async () => {
            mockMicrovm()
            const { studyId } = await setupOtherLabStudy()

            const { ensureWorkspaceAction, getLastSubmissionInfoAction } = await import('./workspaces.actions')

            expectDenied(await ensureWorkspaceAction({ studyId }))
            expectDenied(await getLastSubmissionInfoAction({ studyId }))
        })

        test('the submitting lab still reaches its own study workspace', async () => {
            const { studyId } = await createTestProposalDraft({ enclaveSlug: 'otter719-owner-enclave' })

            const { listWorkspaceFilesAction } = await import('./workspaces.actions')

            expect(actionResult(await listWorkspaceFilesAction({ studyId }))).toMatchObject({ files: [] })
        })
    })
})
