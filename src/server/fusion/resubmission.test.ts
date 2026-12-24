import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/database'
import { writeJobStatus } from '@/database/job-status-writer'
import type { StudyJobStatus } from '@/database/types'
import { lexicalJson } from '@/lib/lexical'
import logger from '@/lib/logger'
import { rowStudyState } from '@/lib/study-screen/dashboard-raw-state'
import type { StudyRow } from '@/lib/study-screen/dashboard-row.types'
import { deleteFusionSourceFileAction, uploadFusionSourceFileAction } from '@/server/actions/fusion-code.actions'
import { getCodeReviewFeedbackAction } from '@/server/actions/review-feedback.actions'
import { resubmitStudyCodeAction, saveCodeResubmissionNoteDraftAction } from '@/server/actions/study-code.actions'
import { fetchStudiesForOrgAction } from '@/server/actions/study-dashboard.actions'
import { uploadWorkspaceFileAction } from '@/server/actions/workspace-files.actions'
import { researcherFacingSource } from '@/server/fusion/code'
import { formFusionRuns } from '@/server/fusion/runs'
import { fusionSourceFilesId } from '@/server/workspace-files'
import { insertTestFusionStudy, type FusionFixture, type FusionSide } from '@/tests/fusion.helpers'
import {
    actionResult,
    cleanupWorkspaceDirs,
    createWorkspaceDir,
    faker,
    mockSessionWithTestData,
    seedAcknowledgedStudyAgreement,
    writeWorkspaceFiles,
} from '@/tests/unit.helpers'

vi.mock('@/server/aws', async () => ({
    ...(await vi.importActual('@/server/aws')),
    deleteFolderContents: vi.fn(),
    storeS3File: vi.fn(),
}))

const NOTE = lexicalJson('Addressed the feedback.')
const workspaceRoots: string[] = []

beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined)
})
afterEach(async () => {
    await cleanupWorkspaceDirs(workspaceRoots)
})

const move = async (side: FusionSide, ...statuses: StudyJobStatus[]) => {
    for (const status of statuses) await writeJobStatus(db, side.jobId, status, { actor: 'qa' })
}

const jobOf = ({ jobId }: FusionSide) =>
    db.selectFrom('studyJob').select(['currentStatus', 'round']).where('id', '=', jobId).executeTakeFirstOrThrow()

const filesOf = async ({ jobId }: FusionSide) =>
    (await db.selectFrom('studyJobFile').select('name').where('studyJobId', '=', jobId).orderBy('name').execute()).map(
        (file) => file.name,
    )

// Both sides submitted and moved on by their own reviewers, with the lab signed in.
const reviewedStudy = async (decisions: { source: StudyJobStatus; destination: StudyJobStatus }) => {
    const fusion = await insertTestFusionStudy()
    await db.deleteFrom('fusionLegRun').where('legId', '=', fusion.legId).execute()
    for (const side of [fusion.source, fusion.destination]) {
        await move(side, 'CODE-SUBMITTED', 'CODE-SCANNED')
        if (decisions[side.role] !== 'CODE-SCANNED') await move(side, decisions[side.role])
        await db
            .insertInto('studyJobFile')
            .values({ studyJobId: side.jobId, name: 'old.R', fileType: 'MAIN-CODE', path: 'old' })
            .execute()
    }
    const { slug } = await db
        .selectFrom('study')
        .innerJoin('org', 'org.id', 'study.submittedByOrgId')
        .select('org.slug')
        .where('study.id', '=', fusion.studyId)
        .executeTakeFirstOrThrow()
    await mockSessionWithTestData({ orgSlug: slug, orgType: 'lab' })
    await seedAcknowledgedStudyAgreement(fusion.studyId)

    const root = await createWorkspaceDir('fusion-resubmit')
    workspaceRoots.push(root)
    await writeWorkspaceFiles(root, fusion.studyId, { 'main.R': 'destination' })
    await writeWorkspaceFiles(root, fusionSourceFilesId(fusion.studyId, fusion.source.org.slug), {
        'source.R': 'source',
    })
    return { ...fusion, labSlug: slug }
}

const sourceCode = (side: FusionSide) => ({
    orgSlug: side.org.slug,
    mainFileName: 'source.R',
})
const ownCode = { mainFileName: 'main.R' }

const resubmitSource = ({ studyId, source }: FusionFixture) =>
    resubmitStudyCodeAction({ studyId, fusionSources: [sourceCode(source)], resubmissionNote: NOTE })

describe('resubmitting code a source asked to change', () => {
    it('opens the next round on that source alone, with its files and the note', async () => {
        const fusion = await reviewedStudy({ source: 'CODE-CHANGES-REQUESTED', destination: 'CODE-APPROVED' })

        expect(actionResult(await resubmitSource(fusion)).studyJobIds).toEqual([fusion.source.jobId])

        expect(await jobOf(fusion.source)).toMatchObject({ round: 2 })
        expect((await jobOf(fusion.source)).currentStatus).toMatch(/CODE-(SUBMITTED|SCANNED)/)
        expect(await filesOf(fusion.source)).toEqual(['source.R'])
        expect(await jobOf(fusion.destination)).toEqual({ currentStatus: 'CODE-APPROVED', round: 1 })
        expect(await filesOf(fusion.destination)).toEqual(['old.R'])

        const thread = (sourceOrgId?: string) => getCodeReviewFeedbackAction({ studyId: fusion.studyId, sourceOrgId })
        expect(actionResult(await thread(fusion.source.org.id))).toMatchObject([
            { entryType: 'RESUBMISSION-NOTE', version: 2 },
        ])
        expect(actionResult(await thread())).toEqual([])
    })

    it('lets the run start once that source approves, without asking the others again', async () => {
        const fusion = await reviewedStudy({ source: 'CODE-CHANGES-REQUESTED', destination: 'CODE-APPROVED' })
        await db
            .updateTable('fusionStudyOrg')
            .set({ containerLocation: 'registry.test/image' })
            .where('studyId', '=', fusion.studyId)
            .execute()
        actionResult(await resubmitSource(fusion))
        const runs = () => db.selectFrom('fusionLegRun').select('status').where('legId', '=', fusion.legId).execute()
        await formFusionRuns(db, fusion.studyId)
        expect(await runs()).toEqual([])

        await move(fusion.source, 'CODE-APPROVED')
        await formFusionRuns(db, fusion.studyId)
        expect(await runs()).toEqual([{ status: 'READY' }])
    })

    it('carries every side that asked, each with the note', async () => {
        const fusion = await reviewedStudy({
            source: 'CODE-CHANGES-REQUESTED',
            destination: 'CODE-CHANGES-REQUESTED',
        })

        actionResult(
            await resubmitStudyCodeAction({
                studyId: fusion.studyId,
                ...ownCode,
                fusionSources: [sourceCode(fusion.source)],
                resubmissionNote: NOTE,
            }),
        )

        for (const side of [fusion.source, fusion.destination]) expect((await jobOf(side)).round).toBe(2)
        const notes = await db
            .selectFrom('studyReviewComment')
            .select('studyJobId')
            .where('studyId', '=', fusion.studyId)
            .where('entryType', '=', 'RESUBMISSION-NOTE')
            .execute()
        expect(notes.map((note) => note.studyJobId).sort()).toEqual(
            [fusion.source.jobId, fusion.destination.jobId].sort(),
        )
    })

    it('opens new jobs for every side once the outputs were decided on', async () => {
        const fusion = await reviewedStudy({ source: 'CODE-APPROVED', destination: 'CODE-APPROVED' })
        for (const side of [fusion.source, fusion.destination]) {
            await move(side, 'JOB-READY', 'JOB-RUNNING', 'RUN-COMPLETE', 'FILES-REJECTED')
        }
        const { studyJobIds } = actionResult(
            await resubmitStudyCodeAction({
                studyId: fusion.studyId,
                ...ownCode,
                fusionSources: [sourceCode(fusion.source)],
                resubmissionNote: NOTE,
            }),
        )

        const jobs = await db
            .selectFrom('studyJob')
            .select(['id', 'round', 'sourceOrgId'])
            .where('studyId', '=', fusion.studyId)
            .where('id', 'not in', [fusion.source.jobId, fusion.destination.jobId])
            .execute()
        expect(jobs.map((job) => job.id).sort()).toEqual([...studyJobIds].sort())
        expect(jobs.map((job) => job.sourceOrgId)).toEqual(expect.arrayContaining([null, fusion.source.org.id]))
        for (const job of jobs) expect(job.round).toBe(2)
        expect(await filesOf(fusion.source)).toEqual(['old.R'])
    })

    it('refuses to leave a side behind once the outputs were decided on', async () => {
        const fusion = await reviewedStudy({ source: 'CODE-APPROVED', destination: 'CODE-APPROVED' })
        for (const side of [fusion.source, fusion.destination]) {
            await move(side, 'JOB-READY', 'JOB-RUNNING', 'RUN-COMPLETE', 'FILES-REJECTED')
        }
        const resubmit = (code: object) =>
            resubmitStudyCodeAction({ studyId: fusion.studyId, resubmissionNote: NOTE, ...code })

        expect(await resubmit(ownCode)).toMatchObject({ error: { code: expect.stringContaining('is missing for') } })
        expect(await resubmit({ fusionSources: [sourceCode(fusion.source)] })).toMatchObject({
            error: { code: expect.stringContaining('is missing for') },
        })
        expect(await jobOf(fusion.source)).toEqual({ currentStatus: 'FILES-REJECTED', round: 1 })
    })

    it('refuses a second resubmission, and a side that did not ask, and changes nothing', async () => {
        const fusion = await reviewedStudy({ source: 'CODE-CHANGES-REQUESTED', destination: 'CODE-APPROVED' })

        expect(
            await resubmitStudyCodeAction({
                studyId: fusion.studyId,
                ...ownCode,
                fusionSources: [sourceCode(fusion.source)],
                resubmissionNote: NOTE,
            }),
        ).toMatchObject({ error: { code: expect.stringContaining('already been submitted') } })
        expect(
            await resubmitStudyCodeAction({
                studyId: fusion.studyId,
                fusionSources: [sourceCode(fusion.destination)],
                resubmissionNote: NOTE,
            }),
        ).toMatchObject({ error: { organization: 'has not asked for changes to its code' } })
        expect(await resubmitStudyCodeAction({ studyId: fusion.studyId, resubmissionNote: NOTE })).toHaveProperty(
            'error',
        )
        expect(await jobOf(fusion.source)).toEqual({ currentStatus: 'CODE-CHANGES-REQUESTED', round: 1 })

        actionResult(await resubmitSource(fusion))
        expect(await resubmitSource(fusion)).toHaveProperty('error')
    })
})

describe('what a lab may change while one source waits for changes', () => {
    const file = () => new File(['x'], `${faker.string.alpha(6)}.R`)

    it('opens the files and the note of that source, and keeps the approved code closed', async () => {
        const { studyId, source } = await reviewedStudy({
            source: 'CODE-CHANGES-REQUESTED',
            destination: 'CODE-APPROVED',
        })
        const orgSlug = source.org.slug

        actionResult(await uploadFusionSourceFileAction({ studyId, orgSlug, file: file() }))
        actionResult(await deleteFusionSourceFileAction({ studyId, orgSlug, fileName: 'source.R' }))
        actionResult(await saveCodeResubmissionNoteDraftAction({ studyId, note: NOTE }))
        expect(await uploadWorkspaceFileAction({ studyId, file: file() })).toHaveProperty('error')
    })

    it('keeps the files of an approved source closed while only the destination asks', async () => {
        const { studyId, source } = await reviewedStudy({
            source: 'CODE-APPROVED',
            destination: 'CODE-CHANGES-REQUESTED',
        })
        const orgSlug = source.org.slug

        expect(await uploadFusionSourceFileAction({ studyId, orgSlug, file: file() })).toHaveProperty('error')
        expect(await deleteFusionSourceFileAction({ studyId, orgSlug, fileName: 'source.R' })).toHaveProperty('error')
        actionResult(await uploadWorkspaceFileAction({ studyId, file: file() }))
    })
})

describe('the side the lab pages and dashboard follow', () => {
    it.each<[StudyJobStatus, StudyJobStatus, 'source' | 'own', string | null]>([
        ['CODE-CHANGES-REQUESTED', 'CODE-SCANNED', 'source', 'CODE-CHANGES-REQUESTED'],
        ['CODE-CHANGES-REQUESTED', 'CODE-APPROVED', 'source', 'CODE-CHANGES-REQUESTED'],
        ['CODE-SCANNED', 'CODE-APPROVED', 'source', null],
        ['CODE-SCANNED', 'CODE-SCANNED', 'own', null],
        ['CODE-APPROVED', 'CODE-CHANGES-REQUESTED', 'own', 'CODE-CHANGES-REQUESTED'],
        ['CODE-APPROVED', 'CODE-APPROVED', 'own', 'CODE-APPROVED'],
    ])('source %s, destination %s: follows the %s code', async (source, destination, followed, decision) => {
        const fusion = await reviewedStudy({ source, destination })

        expect((await researcherFacingSource(db, fusion.studyId))?.orgId ?? null).toBe(
            followed === 'source' ? fusion.source.org.id : null,
        )
        const rows = actionResult(await fetchStudiesForOrgAction({ orgSlug: fusion.labSlug }))
        const row = rows.find((study) => study.id === fusion.studyId) as StudyRow
        expect(rowStudyState(row).codeDecision).toBe(decision)
    })
})
