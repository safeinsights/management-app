import { afterEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/database'
import { isActionError } from '@/lib/errors'
import logger from '@/lib/logger'
import { MAX_STUDY_FILE_COUNT } from '@/lib/types'
import { pathForStudyJobCodeFile } from '@/lib/paths'
import * as aws from '@/server/aws'
import {
    deleteFusionSourceFileAction,
    listFusionSourceFilesAction,
    uploadFusionSourceFileAction,
} from '@/server/actions/fusion-code.actions'
import { submitStudyCodeAction } from '@/server/actions/study-code.actions'
import { onSaveDraftStudyAction } from '@/server/actions/study-proposal.actions'
import { setOrgFusionEnabled } from '@/server/db/fusion-flags'
import { ensureRoundJobForLaunch } from '@/server/db/mutations'
import { fetchCodeEnvForStudyId, getInfoForStudyJobId, getOrgIdForJobId, latestJobForStudy } from '@/server/db/queries'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { ensureFusionRoundJobs } from '@/server/fusion/code'
import { fusionSourceFilesId } from '@/server/workspace-files'
import {
    actionResult,
    cleanupWorkspaceDirs,
    createWorkspaceDir,
    faker,
    insertTestCodeEnv,
    insertTestOrg,
    insertTestStudyOnly,
    mockSessionWithTestData,
    seedAcknowledgedStudyAgreement,
    writeWorkspaceFiles,
} from '@/tests/unit.helpers'

vi.mock('@/server/aws', async () => ({
    ...(await vi.importActual('@/server/aws')),
    deleteFolderContents: vi.fn(),
    storeS3File: vi.fn(),
}))

const workspaceRoots: string[] = []

afterEach(async () => {
    await cleanupWorkspaceDirs(workspaceRoots)
})

const insertOrg = async (type: 'enclave' | 'lab') => {
    const org = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type })
    await setOrgFusionEnabled(db, { orgId: org.id, enabled: true })
    if (type === 'enclave') await insertTestCodeEnv({ orgId: org.id, language: 'R', isTesting: false })
    return org
}

// An approved fusion study with two sources, its code round opened, and a lab member signed in.
const approvedFusionStudy = async () => {
    const [lab, destination, sourceA, sourceB] = [
        await insertOrg('lab'),
        await insertOrg('enclave'),
        await insertOrg('enclave'),
        await insertOrg('enclave'),
    ]
    await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
    const { studyId } = actionResult(
        await onSaveDraftStudyAction({
            orgSlug: destination.slug,
            submittingOrgSlug: lab.slug,
            studyInfo: { title: 'Fusion study', piName: 'PI', language: 'R' },
            fusionSourceOrgSlugs: [sourceA.slug, sourceB.slug],
        }),
    )
    await db
        .updateTable('study')
        .set({ status: 'APPROVED', approvedAt: new Date() })
        .where('id', '=', studyId)
        .execute()
    await seedAcknowledgedStudyAgreement(studyId)
    await ensureRoundJobForLaunch(db, studyId)

    const root = await createWorkspaceDir('fusion-code')
    workspaceRoots.push(root)
    await writeWorkspaceFiles(root, studyId, { 'main.R': 'print("destination")' })
    return { lab, destination, sourceA, sourceB, studyId, root }
}

const writeSourceFiles = async (root: string, studyId: string, orgSlug: string, files: Record<string, string>) => {
    await writeWorkspaceFiles(root, fusionSourceFilesId(studyId, orgSlug), files)
}

const sourceCode = (org: { slug: string }, mainFileName = 'source.R') => ({ orgSlug: org.slug, mainFileName })

const jobsOf = (studyId: string) =>
    db
        .selectFrom('studyJob')
        .select(['id', 'sourceOrgId', 'currentStatus', 'round'])
        .where('studyId', '=', studyId)
        .execute()

const quietErrors = () => vi.spyOn(logger, 'error').mockImplementation(() => undefined)

describe('submitting the code of a fusion study', () => {
    it('submits a job for every Data Partner, each with its own files', async () => {
        const { studyId, root, destination, sourceA, sourceB } = await approvedFusionStudy()
        await writeSourceFiles(root, studyId, sourceA.slug, { 'source.R': 'a', 'helper.R': 'a2' })
        await writeSourceFiles(root, studyId, sourceB.slug, { 'source.R': 'b' })

        const { studyJobId } = actionResult(
            await submitStudyCodeAction({
                studyId,
                mainFileName: 'main.R',
                fusionSources: [sourceCode(sourceA), sourceCode(sourceB)],
            }),
        )

        const jobs = await jobsOf(studyId)
        expect(jobs).toHaveLength(3)
        expect(jobs.every((job) => job.currentStatus !== 'INITIATED' && job.round === 1)).toBe(true)
        expect(jobs.find((job) => job.id === studyJobId)?.sourceOrgId).toBeNull()

        const jobA = jobs.find((job) => job.sourceOrgId === sourceA.id)
        const filesA = await db
            .selectFrom('studyJobFile')
            .select(['name', 'fileType', 'path'])
            .where('studyJobId', '=', jobA!.id)
            .orderBy('name')
            .execute()
        expect(filesA.map((file) => [file.name, file.fileType])).toEqual([
            ['helper.R', 'SUPPLEMENTAL-CODE'],
            ['source.R', 'MAIN-CODE'],
        ])
        // Stored under the source enclave, which is where that enclave reads its jobs from.
        expect(filesA[1].path).toBe(
            pathForStudyJobCodeFile({ orgSlug: sourceA.slug, studyId, studyJobId: jobA!.id }, 'source.R'),
        )
        expect(
            vi
                .mocked(aws.storeS3File)
                .mock.calls.map(([info]) => (info as { orgSlug: string }).orgSlug)
                .sort(),
        ).toEqual([destination.slug, sourceA.slug, sourceA.slug, sourceB.slug].sort())
    })

    it('keeps the study on its own job, whatever the sources have', async () => {
        const { studyId, root, sourceA, sourceB } = await approvedFusionStudy()
        await writeSourceFiles(root, studyId, sourceA.slug, { 'source.R': 'a' })
        await writeSourceFiles(root, studyId, sourceB.slug, { 'source.R': 'b' })
        const { studyJobId } = actionResult(
            await submitStudyCodeAction({
                studyId,
                mainFileName: 'main.R',
                fusionSources: [sourceCode(sourceA), sourceCode(sourceB)],
            }),
        )

        expect((await latestJobForStudy(studyId)).id).toBe(studyJobId)
        const state = await rawStudyStateForStudy(studyId, db)
        expect(state?.jobs.map((job) => job.id)).toEqual([studyJobId])
    })

    it('hands a source job to its own organization, not to the destination', async () => {
        const { studyId, sourceA, destination } = await approvedFusionStudy()
        const { primary, sources } = await ensureFusionRoundJobs(db, studyId)
        const jobA = sources.find((side) => side.orgId === sourceA.id)!.job

        expect(await getInfoForStudyJobId(jobA.id)).toMatchObject({ orgId: sourceA.id, orgSlug: sourceA.slug })
        expect(await getOrgIdForJobId(jobA.id)).toBe(sourceA.id)
        expect(await getInfoForStudyJobId(primary.id)).toMatchObject({ orgId: destination.id })
    })

    it('reuses each side job within a round', async () => {
        const { studyId } = await approvedFusionStudy()

        const first = await ensureFusionRoundJobs(db, studyId)
        const second = await ensureFusionRoundJobs(db, studyId)

        expect(second.sources.map((side) => side.job.id)).toEqual(first.sources.map((side) => side.job.id))
        expect(second.sources.every((side) => !side.job.created)).toBe(true)
        expect(await jobsOf(studyId)).toHaveLength(3)
    })

    it('refuses when a Data Partner has no code, and submits nothing', async () => {
        const { studyId, root, sourceA } = await approvedFusionStudy()
        await writeSourceFiles(root, studyId, sourceA.slug, { 'source.R': 'a' })
        quietErrors()

        const result = await submitStudyCodeAction({
            studyId,
            mainFileName: 'main.R',
            fusionSources: [sourceCode(sourceA)],
        })

        expect(result).toMatchObject({ error: { code: expect.stringContaining('is missing for') } })
        expect((await jobsOf(studyId)).every((job) => job.currentStatus === 'INITIATED')).toBe(true)
    })

    it("checks a source's main file against that source's own code env", async () => {
        const { studyId, root, sourceA, sourceB } = await approvedFusionStudy()
        const destinationEnv = await fetchCodeEnvForStudyId(studyId, db)
        await db
            .updateTable('fusionStudyOrg')
            .set({ codeEnvSnapshot: { ...destinationEnv, commandLines: { py: 'python %f' } } })
            .where('studyId', '=', studyId)
            .where('orgId', '=', sourceA.id)
            .execute()
        await writeSourceFiles(root, studyId, sourceA.slug, { 'source.py': 'a', 'source.R': 'a' })
        await writeSourceFiles(root, studyId, sourceB.slug, { 'source.R': 'b' })
        quietErrors()
        const submit = (mainFileName: string) =>
            submitStudyCodeAction({
                studyId,
                mainFileName: 'main.R',
                fusionSources: [sourceCode(sourceA, mainFileName), sourceCode(sourceB)],
            })

        expect(await submit('source.R')).toMatchObject({ error: expect.anything() })
        actionResult(await submit('source.py'))
    })

    it('refuses code for an organization that is not a source of the study', async () => {
        const { studyId, destination, sourceA, sourceB } = await approvedFusionStudy()
        quietErrors()

        const result = await submitStudyCodeAction({
            studyId,
            mainFileName: 'main.R',
            fusionSources: [sourceCode(sourceA), sourceCode(sourceB), sourceCode(destination)],
        })

        expect(result).toMatchObject({ error: { organization: 'is not a source of this study' } })
    })

    it('refuses source code on an ordinary study', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
        await ensureRoundJobForLaunch(db, study.id)
        const root = await createWorkspaceDir('fusion-code-plain')
        workspaceRoots.push(root)
        await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })
        quietErrors()

        const result = await submitStudyCodeAction({
            studyId: study.id,
            mainFileName: 'main.R',
            fusionSources: [sourceCode({ slug: 'anything' })],
        })

        expect(result).toMatchObject({ error: { study: 'is not a fusion study' } })
    })
})

describe('the files of a source organization', () => {
    it('lists every source, with the files uploaded for it and none of the study own files', async () => {
        const { studyId, sourceA, sourceB } = await approvedFusionStudy()

        actionResult(
            await uploadFusionSourceFileAction({
                studyId,
                orgSlug: sourceA.slug,
                file: new File(['print("a")'], 'source.R'),
            }),
        )

        const { sources } = actionResult(await listFusionSourceFilesAction({ studyId }))
        expect(sources.map((source) => source.slug).sort()).toEqual([sourceA.slug, sourceB.slug].sort())
        expect(sources.find((source) => source.slug === sourceA.slug)?.files.map((file) => file.name)).toEqual([
            'source.R',
        ])
        expect(sources.find((source) => source.slug === sourceB.slug)?.files).toEqual([])
    })

    it('refuses a file that takes the folder over the limit on the number of files', async () => {
        const { studyId, root, sourceA } = await approvedFusionStudy()
        const full = Object.fromEntries(Array.from({ length: MAX_STUDY_FILE_COUNT }, (_, n) => [`f${n}.R`, 'x']))
        await writeSourceFiles(root, studyId, sourceA.slug, full)
        quietErrors()

        const result = await uploadFusionSourceFileAction({
            studyId,
            orgSlug: sourceA.slug,
            file: new File(['x'], 'one-more.R'),
        })

        expect(isActionError(result)).toBe(true)
        const { sources } = actionResult(await listFusionSourceFilesAction({ studyId }))
        expect(sources.find((source) => source.slug === sourceA.slug)?.files).toHaveLength(MAX_STUDY_FILE_COUNT)
    })

    it('deletes a file, and is content when it is already gone', async () => {
        const { studyId, root, sourceA } = await approvedFusionStudy()
        await writeSourceFiles(root, studyId, sourceA.slug, { 'source.R': 'a' })

        actionResult(await deleteFusionSourceFileAction({ studyId, orgSlug: sourceA.slug, fileName: 'source.R' }))
        actionResult(await deleteFusionSourceFileAction({ studyId, orgSlug: sourceA.slug, fileName: 'source.R' }))

        const { sources } = actionResult(await listFusionSourceFilesAction({ studyId }))
        expect(sources.find((source) => source.slug === sourceA.slug)?.files).toEqual([])
    })

    it('refuses a folder for an organization that is not a source, the destination included', async () => {
        const { studyId, destination } = await approvedFusionStudy()
        quietErrors()

        const result = await uploadFusionSourceFileAction({
            studyId,
            orgSlug: destination.slug,
            file: new File(['x'], 'source.R'),
        })

        expect(result).toMatchObject({ error: { organization: 'is not a source of this study' } })
    })

    it('reports what was submitted last for a source', async () => {
        const { studyId, root, sourceA, sourceB } = await approvedFusionStudy()
        await writeSourceFiles(root, studyId, sourceA.slug, { 'source.R': 'a' })
        await writeSourceFiles(root, studyId, sourceB.slug, { 'other.R': 'b' })
        actionResult(
            await submitStudyCodeAction({
                studyId,
                mainFileName: 'main.R',
                fusionSources: [sourceCode(sourceA), sourceCode(sourceB, 'other.R')],
            }),
        )

        const { sources } = actionResult(await listFusionSourceFilesAction({ studyId }))
        expect(sources.find((source) => source.slug === sourceB.slug)).toMatchObject({
            submittedMainFileName: 'other.R',
            submittedFileNames: ['other.R'],
        })
    })
})
