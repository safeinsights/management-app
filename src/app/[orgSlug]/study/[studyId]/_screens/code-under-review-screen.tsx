import { notFound } from 'next/navigation'
import { getCodeReviewFeedbackAction } from '@/server/actions/review-feedback.actions'
import { actionResult } from '@/lib/utils'
import { CodePostSubmissionView } from '../view/code-post-submission-view'
import { loadResearcherCodeJob } from './researcher-code-job'
import type { ScreenComponentProps } from './types'

export async function CodeUnderReviewScreen({ study, source, nav }: ScreenComponentProps) {
    const submitted = await loadResearcherCodeJob({ study, source })
    if (!submitted) notFound()

    const submissionVersion = submitted.job.round
    // Feedback is only meaningful on resubmissions, so skip the query on v1.
    const feedbackEntries =
        submissionVersion > 1
            ? actionResult(await getCodeReviewFeedbackAction({ studyId: study.id, sourceOrgId: source?.orgId }))
            : []

    return (
        <CodePostSubmissionView
            study={study}
            {...submitted}
            nav={nav}
            submissionVersion={submissionVersion}
            feedbackEntries={feedbackEntries}
        />
    )
}
