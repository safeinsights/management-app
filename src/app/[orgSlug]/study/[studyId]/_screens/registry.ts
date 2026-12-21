import type React from 'react'
import type { ScreenId } from '@/lib/study-screen'
import type { ScreenComponentProps } from './types'
import { CodeDecisionScreen } from './code-decision-screen'
import { CodeUnderReviewScreen } from './code-under-review-screen'
import { ProposalFeedbackScreen } from './proposal-feedback-screen'
import { OutputsAwaitingReviewScreen } from './outputs-awaiting-review-screen'
import { StudyOverviewScreen } from './study-overview-screen'
import { ReviewerProposalReviewScreen } from './reviewer-proposal-review-screen'
import { ReviewerProposalFeedbackScreen } from './reviewer-proposal-feedback-screen'
import { ReviewerAgreementsScreen } from './reviewer-agreements-screen'
import { ReviewerCodeReviewScreen } from './reviewer-code-review-screen'
import { ReviewerCodeFeedbackScreen } from './reviewer-code-feedback-screen'
import { OutputsPendingScreen } from './outputs-pending-screen'
import { OutputsFeedbackScreen } from './outputs-feedback-screen'
import { SharedOutputsScreen } from './shared-outputs-screen'
import { ReviewerOutputsPendingScreen } from './reviewer-outputs-pending-screen'
import { ReviewerOutputsWaitingScreen } from './reviewer-outputs-waiting-screen'
import { ReviewerOutputsErroredScreen } from './reviewer-outputs-errored-screen'
import { ReviewerOutputsAvailableScreen } from './reviewer-outputs-available-screen'
import { ReviewerOutputsDecidedScreen } from './reviewer-outputs-decided-screen'

// Screens may be async server components, so the returned node is awaited at the page dispatch
// rather than rendered as a JSX child, which the test harness would not resolve.
export type ScreenComponent = (props: ScreenComponentProps) => React.ReactNode | Promise<React.ReactNode>

// Total, so a missing screen is a compile error rather than a runtime throw.
export const SCREEN_COMPONENTS: Record<ScreenId, ScreenComponent> = {
    'code-approved': CodeDecisionScreen,
    'code-feedback': CodeDecisionScreen,
    'code-under-review': CodeUnderReviewScreen,
    'proposal-feedback': ProposalFeedbackScreen,
    'outputs-awaiting-review': OutputsAwaitingReviewScreen,
    'outputs-pending': OutputsPendingScreen,
    'outputs-feedback': OutputsFeedbackScreen,
    // Both share screens are one component keyed on the id, same as CodeDecisionScreen above.
    'outputs-errored-shared': SharedOutputsScreen,
    'outputs-shared': SharedOutputsScreen,
    'study-overview': StudyOverviewScreen,
    'reviewer-proposal-review': ReviewerProposalReviewScreen,
    'reviewer-proposal-feedback': ReviewerProposalFeedbackScreen,
    'reviewer-agreements': ReviewerAgreementsScreen,
    'reviewer-code-review': ReviewerCodeReviewScreen,
    'reviewer-code-feedback': ReviewerCodeFeedbackScreen,
    'reviewer-outputs-pending': ReviewerOutputsPendingScreen,
    'reviewer-outputs-waiting': ReviewerOutputsWaitingScreen,
    'reviewer-outputs-errored': ReviewerOutputsErroredScreen,
    'reviewer-outputs-available': ReviewerOutputsAvailableScreen,
    'reviewer-outputs-decided': ReviewerOutputsDecidedScreen,
}
