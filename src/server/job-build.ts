import type { CodeEnvSnapshot } from '@/database/types-manual'
import { bareExtension } from '@/lib/paths'
import { triggerBuildImageForJob } from '@/server/aws'
import { getStudyJobFileOfType } from '@/server/db/queries'

type JobBuild = Parameters<typeof triggerBuildImageForJob>[0]

// Separate from starting the build, so a code environment that cannot run the file refuses the approval.
export async function prepareJobBuild({
    codeEnv,
    ...job
}: Pick<JobBuild, 'studyJobId' | 'studyId' | 'orgSlug' | 'containerLocation'> & {
    codeEnv: Pick<CodeEnvSnapshot, 'commandLines' | 'url'>
}): Promise<JobBuild> {
    const mainCode = await getStudyJobFileOfType(job.studyJobId, 'MAIN-CODE')
    const ext = bareExtension(mainCode.name)
    const cmdLine = codeEnv.commandLines[ext]
    if (!cmdLine) throw new Error(`No command line configured for extension ".${ext}" in code environment`)
    return { ...job, codeEntryPointFileName: mainCode.name, cmdLine, codeEnvURL: codeEnv.url }
}
