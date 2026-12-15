import { describe, expect, it, vi } from 'vitest'
import { db, insertTestCodeEnv, insertTestOrg, insertTestStudyJobData } from '@/tests/unit.helpers'
import { ActionFailure } from '@/lib/errors'
import { triggerBuildImageForJob } from '@/server/aws'
import { latestJobForStudy } from '@/server/db/queries'
import { approveJobCode } from './job-code-approval'

vi.mock('@/server/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/server/config')>()),
    SIMULATE_CODE_BUILD: false,
}))

vi.mock('@/server/aws', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/server/aws')>()),
    triggerBuildImageForJob: vi.fn(async () => {}),
}))

describe('approveJobCode', () => {
    // Submitted before the submit actions checked the main file (MANAGEMENT-APP-FPS).
    it('tells the reviewer when the code environment cannot run the main file', async () => {
        const org = await insertTestOrg()
        await insertTestCodeEnv({ orgId: org.id, language: 'R', commandLines: { r: 'Rscript %f' } })
        const { study, job } = await insertTestStudyJobData({ org, language: 'R', jobStatus: 'CODE-SCANNED' })
        await db
            .insertInto('studyJobFile')
            .values({ studyJobId: job.id, name: 'README.md', fileType: 'MAIN-CODE', path: 'code/README.md' })
            .execute()

        const approve = approveJobCode({
            db,
            job: await latestJobForStudy(study.id),
            study,
            userId: study.researcherId,
            studyId: study.id,
            orgSlug: org.slug,
        })

        await expect(approve).rejects.toBeInstanceOf(ActionFailure)
        await expect(approve).rejects.toThrow('.md')
        expect(triggerBuildImageForJob).not.toHaveBeenCalled()
    })
})
