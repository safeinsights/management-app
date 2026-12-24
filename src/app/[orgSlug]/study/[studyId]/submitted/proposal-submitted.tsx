'use client'

import { ErrorAlert } from '@/components/errors'
import { ProposalRequest } from '@/components/study/proposal-initial-request'
import { StepNavigation } from '@/components/study/step-navigation'
import { FeedbackAndNotesSection } from '@/components/study/feedback-and-notes'
import type { ProposalFeedbackEntry } from '@/server/actions/review-feedback.actions'
import type { SelectedStudy } from '@/server/actions/study.actions'
import type { StudyStatus } from '@/database/types'
import type { Submitted } from '@/schema/study'
import { StudyPageHeader } from '@/components/study/study-page-header'
import { SUBMIT_PROPOSAL_STEP } from '@/components/study/proposal-step-header'
import type { StepNav } from '@/lib/study-screen'
import { decisionTimestampForProposalHeader, latestProposalDecider } from '@/lib/studies'
import { StatusAlert, statusAlertTitle } from '@/components/study/status-alert'
import { researcherProposalBanner, type BannerCopy } from '@/lib/study-banners'
import { PageLayout } from '@/components/page-layout'

interface ProposalSubmittedProps {
    orgSlug: string
    study: Submitted<SelectedStudy>
    orgName: string
    /** Every Data Partner the proposal was sent to, as one name. Defaults to orgName. */
    reviewersName?: string
    entries: ProposalFeedbackEntry[]
    studyVersion: number
    feedbackError?: boolean
    // Resolved by the route from the researcher nav table (OTTER-673).
    nav: StepNav
}

function StatusBanner({
    copy,
    study,
    entries,
}: {
    copy: BannerCopy
    study: Submitted<SelectedStudy>
    entries: ProposalFeedbackEntry[]
}) {
    const decidedAt = decisionTimestampForProposalHeader(study, entries)

    return (
        <StatusAlert variant={copy.variant} title={statusAlertTitle(copy.title, decidedAt)}>
            {copy.body}
        </StatusAlert>
    )
}

const STATUSES_EXPECTING_FEEDBACK: StudyStatus[] = ['APPROVED', 'REJECTED', 'CHANGE-REQUESTED']

function FeedbackErrorAlert({ status, feedbackError }: { status: StudyStatus; feedbackError?: boolean }) {
    if (!feedbackError || !STATUSES_EXPECTING_FEEDBACK.includes(status)) return null

    return (
        <ErrorAlert
            error="Unable to load feedback and notes. Please try refreshing the page."
            data-testid="feedback-error-alert"
        />
    )
}

export function ProposalSubmitted({
    orgSlug,
    study,
    orgName,
    reviewersName = orgName,
    entries,
    studyVersion,
    feedbackError,
    nav,
}: ProposalSubmittedProps) {
    const bannerCopy = researcherProposalBanner(study.status, {
        dataPartner: orgName,
        submittedTo: reviewersName,
        decidedBy: latestProposalDecider(entries) ?? orgName,
        version: studyVersion,
    })

    // The header cannot tell an element that renders nothing from one that does, so ARCHIVED (no
    // banner copy) must pass nothing at all.
    const banner = bannerCopy ? <StatusBanner copy={bannerCopy} study={study} entries={entries} /> : null

    return (
        <PageLayout header={<StudyPageHeader study={study} step={SUBMIT_PROPOSAL_STEP} />}>
            {/* The banner title carries the round ("Proposal resubmitted…"), so the heading no
                longer needs the "Initial request 2.0" counter (OTTER-762). */}
            <ProposalRequest
                study={study}
                orgSlug={orgSlug}
                stepLabel={SUBMIT_PROPOSAL_STEP.label}
                heading={SUBMIT_PROPOSAL_STEP.heading}
                banner={banner}
                initialExpanded={false}
            />
            <FeedbackErrorAlert status={study.status} feedbackError={feedbackError} />
            <FeedbackAndNotesSection entries={entries} />
            <StepNavigation nav={nav} />
        </PageLayout>
    )
}
