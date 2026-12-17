import { notFound } from 'next/navigation'
import { codeDecisionForScreen, projectStudyState } from '@/lib/study-screen'
import { isSubmittedStudy } from '@/schema/study'
import { CodePostDecisionView } from '../view/code-post-decision-view'
import { loadCodeReviewFeedback } from '../view/load-code-review-feedback'
import { loadResearcherCodeJob } from './researcher-code-job'
import type { ScreenComponentProps } from './types'

// code-approved and code-feedback both render this view; codeDecisionForScreen reads back which one
// the rule table picked, so the banner cannot disagree with the page that routed.
export async function CodeDecisionScreen({ study, raw, descriptor, source, nav }: ScreenComponentProps) {
    const state = projectStudyState(raw)
    const decision = codeDecisionForScreen(descriptor.screen, state)
    if (!decision) notFound()

    const submitted = await loadResearcherCodeJob({ study, source })
    if (!submitted) notFound()
    if (!isSubmittedStudy(study)) notFound()
    const { entries, feedbackLoadError } = await loadCodeReviewFeedback(study.id, source?.orgId)

    return (
        <CodePostDecisionView
            study={study}
            {...submitted}
            entries={entries}
            latestJobStatus={decision.status}
            nav={nav}
            feedbackLoadError={feedbackLoadError}
        />
    )
}
