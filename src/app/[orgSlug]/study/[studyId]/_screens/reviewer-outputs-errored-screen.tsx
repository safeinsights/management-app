import { AlertNotFound } from '@/components/errors'
import { StatusAlert, STATUS_ALERT_VARIANT, statusAlertTitle } from '@/components/study/status-alert'
import { OutputsReviewPanel } from '@/components/study/outputs-review-panel'
import { ReviewBeforeSharingBanner } from '@/components/study/review-before-sharing-banner'
import { StudyPageHeader } from '@/components/study/study-page-header'
import { RunFusionAgainSection } from '@/components/study/run-fusion-again-section'
import { REVIEW_OUTPUTS_STEP } from '@/components/study/proposal-step-header'
import { jobErrorDetails, type JobErrorDetails } from '@/lib/job-error-details'
import { latestStatusAt } from '@/lib/study-job-status'
import { awaitingFilesDecisionOnError, projectStudyState } from '@/lib/study-screen'
import { latestRecordedJobFailureReason, latestSubmittedJobForStudy } from '@/server/db/queries'
import { canRunFusionAgain } from '@/server/fusion/run-again'
import { currentDb } from '@/server/request-context'
import { priorRunsForReviewer, reviewJobIdFor } from './reviewer-outputs'
import type { ScreenComponentProps } from './types'

// OTTER-524 names the stage that failed and says plainly when no error log exists. OTTER-769
// replaces both with a single sentence once a key can open the log.
const ErroredBanner = ({ erroredAt, details }: { erroredAt: Date | string | null; details: JobErrorDetails }) => (
    <StatusAlert variant={STATUS_ALERT_VARIANT.action} title={statusAlertTitle('Code errored', erroredAt)}>
        {details.bannerText}
    </StatusAlert>
)

const RunAgain = ({ isVisible, orgSlug, jobId }: { isVisible: boolean; orgSlug: string; jobId: string }) =>
    isVisible ? <RunFusionAgainSection orgSlug={orgSlug} jobId={jobId} /> : null

export async function ReviewerOutputsErroredScreen({
    study,
    raw,
    orgSlug,
    phasedNav,
}: Pick<ScreenComponentProps, 'study' | 'raw' | 'orgSlug' | 'phasedNav'>) {
    const job = await latestSubmittedJobForStudy(study.id)
    if (!job) {
        return <AlertNotFound title="No submission found" message="This study has no submitted code to review." />
    }

    // The same predicate the routing rules use, so routing and rendering cannot disagree.
    const state = projectStudyState(raw)
    if (!awaitingFilesDecisionOnError(state)) {
        return <AlertNotFound title="No error found" message="This study has not encountered an error." />
    }

    const labName = study.submittingLabName
    const erroredAt = latestStatusAt(job.statusChanges, 'JOB-ERRORED')
    // Reviewer-scoped query, so the raw reason never reaches the researcher.
    const recordedReason = await latestRecordedJobFailureReason(job.id)
    // Banner copy and key gate read the same predicate, so the screen cannot promise a key form
    // it does not render (OTTER-524).
    const details = jobErrorDetails(job.statusChanges, job.files ?? [], recordedReason)
    const priorRuns = await priorRunsForReviewer(study, job.id)
    const isRepeatable = study.isFusion && (await canRunFusionAgain(currentDb(), study.id))

    return (
        <OutputsReviewPanel
            orgSlug={orgSlug}
            studyId={study.id}
            job={job}
            reviewJobId={reviewJobIdFor(raw, job.id)}
            priorRuns={priorRuns}
            labName={labName}
            header={<StudyPageHeader study={study} step={REVIEW_OUTPUTS_STEP} />}
            lockedBanner={<ErroredBanner erroredAt={erroredAt} details={details} />}
            unlockedBanner={<ReviewBeforeSharingBanner labName={labName} />}
            nav={phasedNav}
            // A failed run producing nothing is routine, so the round must still be closable.
            // Deliberately not set on the outputs-available screen (OTTER-524).
            allowDecisionWithoutArtifacts
            runAgain={<RunAgain isVisible={isRepeatable} orgSlug={orgSlug} jobId={job.id} />}
        />
    )
}
