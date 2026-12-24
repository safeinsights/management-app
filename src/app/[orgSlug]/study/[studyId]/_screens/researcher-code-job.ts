import { latestSubmittedJobForStudy } from '@/server/db/queries'
import { listWorkspaceFileActivityAction } from '@/server/actions/workspaces.actions'
import { actionResult } from '@/lib/utils'
import type { ScreenComponentProps } from './types'

// The submitted code a researcher's code screen shows, and whose reviewers have it.
export async function loadResearcherCodeJob({ study, source }: Pick<ScreenComponentProps, 'study' | 'source'>) {
    const job = await latestSubmittedJobForStudy(study.id, { sourceOrgId: source?.orgId })
    if (!job) return null
    return {
        job,
        // File activity is recorded by name for the study's own files; a source's file may share a name.
        activityByName: source
            ? {}
            : actionResult(await listWorkspaceFileActivityAction({ studyId: study.id, jobId: job.id })),
        reviewingOrgName: source?.name ?? study.orgName,
    }
}
