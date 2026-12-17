import { type DBExecutor } from '@/database'
import { fetchCodeEnvForStudyId, type LatestJobForStudy } from '@/server/db/queries'
import { triggerBuildImageForJob } from '@/server/aws'
import { SIMULATE_CODE_BUILD } from '@/server/config'
import { isFusionStudy } from '@/server/db/fusion'
import { formFusionRuns } from '@/server/fusion/runs'
import { prepareJobBuild } from '@/server/job-build'
import { transitionJob } from '@/server/job-transitions'

export async function approveJobCode({
    db,
    job,
    study,
    userId,
    studyId,
    orgSlug,
}: {
    db: DBExecutor
    job: LatestJobForStudy
    study: { orgId: string; containerLocation: string }
    userId: string
    studyId: string
    orgSlug: string
}) {
    // Every caller is a decision action, which publishes its own decision event.
    await transitionJob(db, job.id, 'CODE-APPROVED', { actor: 'reviewer', userId, publish: false })

    // Nothing is built for one side of a fusion study until every side has approved its code.
    if (await isFusionStudy(db, studyId)) {
        await formFusionRuns(db, studyId)
        return
    }

    if (SIMULATE_CODE_BUILD) {
        await transitionJob(db, job.id, 'JOB-READY', { actor: 'system', userId, publish: false })
    } else {
        // The study runs the code env frozen when its language was chosen.
        const codeEnv = await fetchCodeEnvForStudyId(studyId, db)
        await triggerBuildImageForJob(
            await prepareJobBuild({
                studyJobId: job.id,
                studyId,
                orgSlug,
                containerLocation: study.containerLocation,
                codeEnv,
            }),
        )
    }
}
