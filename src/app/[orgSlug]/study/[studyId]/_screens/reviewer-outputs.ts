import { hasOutputsDecision } from '@/lib/study-job-status'
import { latestJob, type RawStudyState } from '@/lib/study-screen'
import type { SelectedStudy } from '@/server/actions/study.actions'
import { mayOpenOutputs } from '@/server/db/fusion-outputs'
import { priorCodeRunsForStudy } from '@/server/db/queries'
import { currentDb } from '@/server/request-context'

// A source of a fusion study can open an earlier run only if the destination approved it, which a run
// that ended without any decision never was.
export async function priorRunsForReviewer(study: SelectedStudy, latestJobId: string) {
    const runs = await priorCodeRunsForStudy(study.id, latestJobId)
    if (!study.reviewedSourceOrgId) return runs
    return runs.filter((run) => hasOutputsDecision(run.statusChanges.map((change) => change.status)))
}

export const canReviewerOpenOutputs = async ({ reviewedSourceOrgId }: SelectedStudy, studyJobId: string) =>
    !reviewedSourceOrgId || mayOpenOutputs(currentDb(), { studyJobId, orgId: reviewedSourceOrgId })

// The job whose feedback draft and live updates belong to this Data Partner: its own, although a source
// of a fusion study reviews the destination's outputs.
export const reviewJobIdFor = (raw: RawStudyState, outputsJobId: string) => latestJob(raw.jobs)?.id ?? outputsJobId
