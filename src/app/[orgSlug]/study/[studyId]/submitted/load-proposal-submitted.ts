import { captureException } from '@sentry/nextjs'
import { getProposalFeedbackForStudyAction, type ProposalFeedbackEntry } from '@/server/actions/review-feedback.actions'
import { SelectedStudy } from '@/server/actions/study.actions'
import { deriveStudyVersion, reviewingPartnersName } from '@/lib/studies'
import { isActionError } from '@/lib/errors'
import type { Submitted } from '@/schema/study'

export type ProposalSubmittedData = {
    orgName: string
    /** Every Data Partner the proposal was sent to, as one name. */
    reviewersName: string
    entries: ProposalFeedbackEntry[]
    studyVersion: number
    feedbackError: boolean
}

// Shared by /submitted and the proposal-feedback /view screen so they render identically.
export async function loadProposalSubmittedData(study: Submitted<SelectedStudy>): Promise<ProposalSubmittedData> {
    const feedbackResult = await getProposalFeedbackForStudyAction({ studyId: study.id })

    const feedbackError = isActionError(feedbackResult)
    if (feedbackError) {
        captureException(new Error(`Failed to fetch proposal feedback for study ${study.id}: ${feedbackResult.error}`))
    }

    const entries = feedbackError ? [] : feedbackResult
    return {
        orgName: study.orgName,
        reviewersName: reviewingPartnersName(study),
        entries,
        studyVersion: deriveStudyVersion(entries),
        feedbackError,
    }
}
