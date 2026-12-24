import type { ReactNode } from 'react'
import { OrgName } from '@/components/study/org-name'
import { STATUS_ALERT_VARIANT, type StatusAlertVariant } from '@/components/study/status-alert'
import type { ReviewDecision, StudyStatus } from '@/database/types'
import { listNames } from '@/lib/utils'
import type { CodeDecisionStatus } from '@/lib/study-job-status'
import type { SharedOutputsScreenId } from '@/lib/study-screen'

export type BannerCopy = {
    variant: StatusAlertVariant
    title: string
    body: ReactNode
}

export type BannerParams = {
    dataPartner: string
    /** Everyone a submission went to, as one name, when that is more than dataPartner. */
    submittedTo?: string
    /** The Data Partner whose decision sent the proposal back or ended it, when that is not dataPartner. */
    decidedBy?: string
    /** Submission round. Anything above 1 renders the resubmission title. */
    version?: number
}

const AWAITING_PROPOSAL_REVIEW =
    'An email notification will be sent as your proposal progresses through the review. Reviews typically take 7 to 10 days.'

// Shared by both errored-run banners
const RESOLVE_CODE_ERROR_TITLE = 'Resolve the code error to proceed'

const awaitingCodeReview = (dataPartner: string) => (
    <>
        Your code and an AI summary of its behavior will be shared with <OrgName>{dataPartner}</OrgName>. An email
        notification will be sent as your code progresses through the review. Reviews typically take 7 to 10 days.
    </>
)

// "A, B, and C have reviewed", "A has reviewed".
const hasOrHave = (everyone: string, dataPartner: string) => (everyone === dataPartner ? 'has' : 'have')

const resubmissionTitle = (noun: string, dataPartner: string, version: number) =>
    version > 1 ? `${noun} v${version}.0 resubmitted to ${dataPartner}` : `${noun} submitted to ${dataPartner}`

export function researcherProposalBanner(
    status: StudyStatus,
    { dataPartner, submittedTo = dataPartner, decidedBy = dataPartner, version = 1 }: BannerParams,
): BannerCopy | null {
    switch (status) {
        case 'PENDING-REVIEW':
            return {
                variant: STATUS_ALERT_VARIANT.informative,
                title: resubmissionTitle('Proposal', submittedTo, version),
                body: AWAITING_PROPOSAL_REVIEW,
            }
        case 'CHANGE-REQUESTED':
            return {
                variant: STATUS_ALERT_VARIANT.action,
                title: 'Revision requested',
                body: (
                    <>
                        <OrgName>{decidedBy}</OrgName> has reviewed your proposal and requested changes. Read their
                        feedback below, then revise and resubmit.
                    </>
                ),
            }
        case 'APPROVED':
            return {
                variant: STATUS_ALERT_VARIANT.success,
                title: 'Proposal approved',
                body: (
                    <>
                        <OrgName>{submittedTo}</OrgName> {hasOrHave(submittedTo, dataPartner)} reviewed and approved
                        your proposal. Read their feedback below, then proceed to the next step.
                    </>
                ),
            }
        case 'REJECTED':
            return {
                variant: STATUS_ALERT_VARIANT.decline,
                title: 'Proposal declined',
                body: (
                    <>
                        <OrgName>{decidedBy}</OrgName> has reviewed your proposal and is unable to support it. Read
                        their feedback below for more details.
                    </>
                ),
            }
        default:
            return null
    }
}

export function researcherCodeSubmittedBanner({ dataPartner, version = 1 }: BannerParams): BannerCopy {
    return {
        variant: STATUS_ALERT_VARIANT.informative,
        title: resubmissionTitle('Code', dataPartner, version),
        body: awaitingCodeReview(dataPartner),
    }
}

export function researcherCodeDecisionBanner(status: CodeDecisionStatus, { dataPartner }: BannerParams): BannerCopy {
    switch (status) {
        case 'CODE-APPROVED':
            return {
                variant: STATUS_ALERT_VARIANT.success,
                title: 'Code approved',
                body: (
                    <>
                        <OrgName>{dataPartner}</OrgName> has reviewed and approved your code to run in their secure
                        enclave. An email notification will be sent when outputs become available.
                    </>
                ),
            }
        case 'CODE-CHANGES-REQUESTED':
            return {
                variant: STATUS_ALERT_VARIANT.action,
                title: 'Revision requested on your code',
                body: (
                    <>
                        <OrgName>{dataPartner}</OrgName> has reviewed your code and requested changes or more
                        information. Read the feedback below, then update your code and resubmit it.
                    </>
                ),
            }
        case 'CODE-REJECTED':
            return {
                variant: STATUS_ALERT_VARIANT.decline,
                title: 'Code declined',
                body: (
                    <>
                        <OrgName>{dataPartner}</OrgName> has determined this code does not meet the requirements to
                        proceed. Please review their feedback below. No further code submissions will be accepted for
                        this study, but you may submit a new study proposal. If you believe this decision was made in
                        error, contact SafeInsights.
                    </>
                ),
            }
    }
}

export type PhasedBannerCopy = {
    locked: BannerCopy
    unlocked: BannerCopy
}

export function researcherSharedOutputsBanner(
    screen: SharedOutputsScreenId,
    { dataPartner, submittedTo = dataPartner }: BannerParams,
): PhasedBannerCopy {
    // Every Data Partner of a fusion study approves before its outputs are shared.
    const verb = hasOrHave(submittedTo, dataPartner)
    switch (screen) {
        case 'outputs-shared':
            return {
                locked: {
                    variant: STATUS_ALERT_VARIANT.action,
                    title: 'Decrypt to view your outputs and feedback',
                    body: (
                        <>
                            <OrgName>{submittedTo}</OrgName> {verb} reviewed and shared the outputs for the latest code
                            run. Enter your security key to view them.
                        </>
                    ),
                },
                unlocked: {
                    variant: STATUS_ALERT_VARIANT.success,
                    title: 'Outputs and feedback available',
                    body: 'Review the outputs and feedback for the latest code run below. If they do not meet your expectations, you can update your code and resubmit.',
                },
            }
        // OTTER-781: the run still has to be fixed, so decrypting concludes nothing — action, not success.
        case 'outputs-errored-shared':
            return {
                locked: {
                    variant: STATUS_ALERT_VARIANT.action,
                    title: 'Code run errored. Decrypt to view your outputs and feedback',
                    body: (
                        <>
                            <OrgName>{submittedTo}</OrgName> {verb} shared the outputs and feedback for the latest code
                            run. Enter your security key to view them and diagnose the issue.
                        </>
                    ),
                },
                unlocked: {
                    variant: STATUS_ALERT_VARIANT.action,
                    title: RESOLVE_CODE_ERROR_TITLE,
                    body: 'Review the outputs and feedback for the latest code run below to understand why it failed, then update your code and resubmit.',
                },
            }
    }
}

// Outputs withheld (OTTER-695/697): feedback shared without the outputs themselves.
export function researcherOutputsFeedbackBanner(
    { runErrored }: { runErrored: boolean },
    { dataPartner }: BannerParams,
): BannerCopy {
    if (runErrored) {
        return {
            variant: STATUS_ALERT_VARIANT.action,
            title: RESOLVE_CODE_ERROR_TITLE,
            body: (
                <>
                    <OrgName>{dataPartner}</OrgName> has shared feedback on why the latest code run failed. No output
                    files were shared. Review the feedback below, then update your code and resubmit.
                </>
            ),
        }
    }
    return {
        variant: STATUS_ALERT_VARIANT.action,
        title: 'Feedback available',
        body: (
            <>
                <OrgName>{dataPartner}</OrgName> has shared feedback on the latest code run. No output files were
                shared. When you are ready, update your code and resubmit.
            </>
        ),
    }
}

// The outputs step from code approval onward, including a failed run the reviewer has yet to triage.
// The error itself stays undisclosed until then (OTTER-598), but the copy must not claim the code is
// still running.
export function researcherOutputsPendingBanner({ runErrored }: { runErrored: boolean }): BannerCopy {
    if (runErrored) {
        return {
            variant: STATUS_ALERT_VARIANT.informative,
            title: 'Outputs not ready, awaiting review',
            body: 'Code processing has finished and is with the data partner for review. An email notification will be sent when your outputs are ready or if anything needs your attention.',
        }
    }
    return {
        variant: STATUS_ALERT_VARIANT.informative,
        title: 'Outputs not ready, code processing started',
        body: 'Your code is running in the secure enclave. This can take a while, depending on how complex it is. An email notification will be sent when your outputs are ready or if anything goes wrong.',
    }
}

// OTTER-785: the run finished cleanly and the outputs sit with the data partner, who has recorded no
// files decision yet. statusAlertTitle appends the completion date at the call site.
export function researcherOutputsAwaitingReviewBanner({ dataPartner }: BannerParams): BannerCopy {
    return {
        variant: STATUS_ALERT_VARIANT.informative,
        title: `Code run complete, outputs under review by ${dataPartner}`,
        body: (
            <>
                Outputs have now been made available to <OrgName>{dataPartner}</OrgName> for their review. An email
                notification will be sent when outputs or feedback are shared. Reviews typically take 7 to 10 days.
            </>
        ),
    }
}

export type ReviewerBannerParams = {
    researchLab: string
    reviewerName?: string | null
    version?: number
}

const attributedTo = (action: string, reviewerName?: string | null) =>
    reviewerName ? `${action} by ${reviewerName}` : action

export function reviewerProposalNeedsReviewBanner({ researchLab, version = 1 }: ReviewerBannerParams): BannerCopy {
    return {
        variant: STATUS_ALERT_VARIANT.action,
        title:
            version > 1 ? `Revised proposal submitted by ${researchLab}` : `New proposal submitted by ${researchLab}`,
        body: (
            <>
                <OrgName>{researchLab}</OrgName> is requesting permission to run their code in your secure enclave.
                Review the proposal below and share your decision and feedback.
            </>
        ),
    }
}

export function reviewerProposalDecisionBanner(
    decision: ReviewDecision,
    { researchLab, reviewerName }: ReviewerBannerParams,
): BannerCopy {
    switch (decision) {
        case 'APPROVE':
            return {
                variant: STATUS_ALERT_VARIANT.informative,
                title: attributedTo('Proposal approved', reviewerName),
                body: (
                    <>
                        This proposal has been approved. An email notification will be sent when{' '}
                        <OrgName>{researchLab}</OrgName> moves to the next step.
                    </>
                ),
            }
        case 'NEEDS-CLARIFICATION':
            return {
                variant: STATUS_ALERT_VARIANT.informative,
                title: attributedTo('Revision requested', reviewerName),
                body: (
                    <>
                        A revision has been requested. An email notification will be sent when{' '}
                        <OrgName>{researchLab}</OrgName> resubmits the proposal.
                    </>
                ),
            }
        case 'REJECT':
            return {
                variant: STATUS_ALERT_VARIANT.decline,
                title: attributedTo('Proposal declined', reviewerName),
                body: 'This proposal has been declined. No further action is required.',
            }
    }
}

export function reviewerCodeNeedsReviewBanner({ researchLab, version = 1 }: ReviewerBannerParams): BannerCopy {
    return {
        variant: STATUS_ALERT_VARIANT.action,
        title: version > 1 ? `Revised code submitted by ${researchLab}` : `New code submitted by ${researchLab}`,
        body: 'Review the code files and AI summary to inform your code evaluation and decision.',
    }
}

export function reviewerCodeDecisionBanner(
    decision: ReviewDecision,
    { researchLab, reviewerName }: ReviewerBannerParams,
): BannerCopy {
    switch (decision) {
        case 'APPROVE':
            return {
                variant: STATUS_ALERT_VARIANT.informative,
                title: attributedTo('Code approved', reviewerName),
                body: 'The code will now run in your secure enclave. An email notification will be sent when the outputs are ready for review.',
            }
        case 'NEEDS-CLARIFICATION':
            return {
                variant: STATUS_ALERT_VARIANT.informative,
                title: attributedTo('Revision requested', reviewerName),
                body: (
                    <>
                        A revision has been requested. An email notification will be sent when{' '}
                        <OrgName>{researchLab}</OrgName> resubmits their code.
                    </>
                ),
            }
        case 'REJECT':
            return {
                variant: STATUS_ALERT_VARIANT.decline,
                title: attributedTo('Code declined', reviewerName),
                body: 'This study code was rejected and the study was ended. No further action is required at this time.',
            }
    }
}

type ReviewerOutputsDecisionFlags = {
    resultsErrored: boolean
    resultsApproved: boolean
}

export function reviewerOutputsDecisionBanner(
    { resultsErrored, resultsApproved }: ReviewerOutputsDecisionFlags,
    { researchLab, reviewerName }: ReviewerBannerParams,
): BannerCopy {
    if (resultsErrored && resultsApproved) {
        return {
            variant: STATUS_ALERT_VARIANT.informative,
            title: attributedTo('Code errored. Outputs and feedback shared', reviewerName),
            body: (
                <>
                    The study code failed to process. Outputs and feedback have been shared with{' '}
                    <OrgName>{researchLab}</OrgName>. We will notify you when they resubmit.
                </>
            ),
        }
    }
    if (resultsErrored) {
        return {
            variant: STATUS_ALERT_VARIANT.informative,
            title: attributedTo('Code errored. Feedback shared', reviewerName),
            body: (
                <>
                    The study code failed to process. Feedback has been shared with <OrgName>{researchLab}</OrgName>{' '}
                    without the outputs. We will notify you when they resubmit.
                </>
            ),
        }
    }
    if (resultsApproved) {
        return {
            variant: STATUS_ALERT_VARIANT.informative,
            title: attributedTo('Outputs and feedback shared', reviewerName),
            body: (
                <>
                    The outputs from the latest code run were reviewed and shared with <OrgName>{researchLab}</OrgName>{' '}
                    along with your feedback.
                </>
            ),
        }
    }
    return {
        variant: STATUS_ALERT_VARIANT.informative,
        title: attributedTo('Feedback shared', reviewerName),
        body: (
            <>
                Feedback has been shared with <OrgName>{researchLab}</OrgName> without the outputs. We will notify you
                when they resubmit.
            </>
        ),
    }
}

type OutputsWaitingParams = {
    /** The Data Partner reading this has approved sharing the outputs. */
    hasDecided: boolean
    resultsErrored: boolean
    researchLab: string
    destination: string
    /** The Data Partners of the fusion study that have not decided. */
    waitingFor: string[]
}

// A fusion study's outputs while another Data Partner decides on them: the destination first, then the sources.
export function outputsWaitingBanner({
    hasDecided,
    resultsErrored,
    researchLab,
    destination,
    waitingFor,
}: OutputsWaitingParams): BannerCopy {
    if (hasDecided) {
        return {
            variant: STATUS_ALERT_VARIANT.informative,
            title: 'Your decision was submitted',
            body: (
                <>
                    The outputs will be shared with <OrgName>{researchLab}</OrgName> once every Data Partner approves.
                    Waiting for <OrgName>{listNames(waitingFor)}</OrgName>.
                </>
            ),
        }
    }
    const opening = resultsErrored ? 'The study code failed to process. ' : ''
    return {
        variant: STATUS_ALERT_VARIANT.informative,
        title: resultsErrored ? 'Code errored' : 'Outputs are in review',
        body: (
            <>
                {opening}
                <OrgName>{destination}</OrgName> reviews the outputs first. You can review them once it approves sharing
                them with <OrgName>{researchLab}</OrgName>.
            </>
        ),
    }
}
