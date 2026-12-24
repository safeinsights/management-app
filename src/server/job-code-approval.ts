import { type DBExecutor } from '@/database'
import {
    fetchCodeEnvForStudyId,
    fetchCodeEnvForStudyIdOrNull,
    getStudyJobFileOfType,
    type LatestJobForStudy,
} from '@/server/db/queries'
import { triggerBuildImageForJob } from '@/server/aws'
import { SIMULATE_CODE_BUILD } from '@/server/config'
import { ActionFailure } from '@/lib/errors'
import { bareExtension } from '@/lib/paths'
import { isFusionStudy } from '@/server/db/fusion'
import { formFusionRuns } from '@/server/fusion/runs'
import { transitionJob } from '@/server/job-transitions'
import type { CommandLines } from '@/database/types'

// errorToString shows it as "Main file <message>". bareExtension('Makefile') is "makefile", so a
// name with no dot needs its own message, or the researcher reads about a ".makefile" file type.
const notRunnable = (mainFileName: string, remedy: string) => ({
    'main file': mainFileName.includes('.')
        ? `cannot run: the code environment has no command line for ".${bareExtension(mainFileName)}" files. ${remedy}`
        : `cannot run: it has no file extension. ${remedy}`,
})

// The workspace offers every file as the main file, a README.md too, and a submission the code env
// cannot run used to fail only when the reviewer approved it (MANAGEMENT-APP-FPS).
// A fusion source's side is built in its own code env, which may run other files than the destination's.
async function fusionSourceCodeEnv(db: DBExecutor, studyId: string, sourceOrgSlug: string) {
    const side = await db
        .selectFrom('fusionStudyOrg')
        .innerJoin('org', 'org.id', 'fusionStudyOrg.orgId')
        .select('fusionStudyOrg.codeEnvSnapshot')
        .where('fusionStudyOrg.studyId', '=', studyId)
        .where('org.slug', '=', sourceOrgSlug)
        .executeTakeFirst()
    return side?.codeEnvSnapshot ?? null
}

export async function requireRunnableMainFile(
    db: DBExecutor,
    studyId: string,
    mainFileName: string,
    sourceOrgSlug?: string,
) {
    // A study with no code env cannot run at all; approval reports that, not the submission.
    const codeEnv = sourceOrgSlug
        ? await fusionSourceCodeEnv(db, studyId, sourceOrgSlug)
        : await fetchCodeEnvForStudyIdOrNull(studyId, db)
    if (!codeEnv) return
    const ext = bareExtension(mainFileName)
    if (!codeEnv.commandLines[ext]) throw new ActionFailure(notRunnable(mainFileName, 'Choose another main file'))
}

function commandLineForMainFile(commandLines: CommandLines, mainFileName: string) {
    const ext = bareExtension(mainFileName)
    const cmdLine = commandLines[ext]
    if (!cmdLine) {
        throw new ActionFailure(notRunnable(mainFileName, 'Request changes so the researcher can choose another'))
    }
    return cmdLine
}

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
        const image = await fetchCodeEnvForStudyId(studyId, db)

        const mainCode = await getStudyJobFileOfType(job.id, 'MAIN-CODE')
        const cmdLine = commandLineForMainFile(image.commandLines, mainCode.name)

        await triggerBuildImageForJob({
            studyJobId: job.id,
            studyId,
            orgSlug,
            containerLocation: study.containerLocation,
            codeEntryPointFileName: mainCode.name,
            cmdLine,
            codeEnvURL: image.url,
        })
    }
}
