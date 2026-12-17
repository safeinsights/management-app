'use client'

import { useProposalReviewMutation } from '@/hooks/use-proposal-review-mutation'
import { useReviewDecision } from '@/hooks/use-review-decision'
import { useReviewFeedback } from '@/hooks/use-review-feedback'
import { useYjsDecisionMap } from '@/hooks/use-yjs-decision-map'
import { StudyPageHeader } from '@/components/study/study-page-header'
import { StudyKickOutProvider } from '@/hooks/use-study-status-on-reconnect'
import { ReviewFeedbackProviderShare, useReviewFeedbackProvider } from '@/lib/realtime/review-feedback-provider-context'
import { PROPOSAL_DECISION_MAP_NAME } from '@/lib/collaboration-documents'
import { type Decision, PROPOSAL_DECISIONS } from '@/lib/review-decision'
import { isSubmittedProposalReviewStatus } from '@/lib/proposal-review'
import { ReviewSubmissionListener } from './review-submission-listener'
import { ProposalReviewLayoutView } from './proposal-review-layout-view'
import { DecisionConfirmationModal } from './decision-confirmation-modal'
import { Alert, Button, Group } from '@mantine/core'
import { type FC, useState } from 'react'
import type { ProposalFeedbackEntry } from '@/server/actions/review-feedback.actions'
import { FeedbackAndNotesSection } from '@/components/study/feedback-and-notes'
import { ProposalSection, proposalReviewStep } from './proposal-section'
import { DECISION_RADIO_NAME, ReviewDecisionSection } from './review-decision-section'
import { ReviewFeedbackSection } from './review-feedback-section'
import { type StudyForReview } from './review-types'

const REVIEW_EDITABLE_STATUSES = ['PENDING-REVIEW'] as const

const FEEDBACK_INPUT_ID = 'review-feedback'
const ACTIONS_BAR_ID = 'review-actions-bar'

function scrollToFirstInvalidField(feedbackFlagged: boolean) {
    const target = feedbackFlagged
        ? document.getElementById(FEEDBACK_INPUT_ID)
        : document.querySelector(`input[name="${DECISION_RADIO_NAME}"]`)

    if (!target) return
    target.scrollIntoView({ block: 'center', behavior: 'smooth' })

    if (target instanceof HTMLElement) target.focus({ preventScroll: true })
}

type ProposalReviewViewProps = {
    orgSlug: string
    study: StudyForReview
    priorEntries: ProposalFeedbackEntry[]
    reviewVersion: number
}

function useProposalReview({
    orgSlug,
    studyId,
    reviewVersion,
    submittingLabName,
}: {
    orgSlug: string
    studyId: string
    reviewVersion: number
    submittingLabName: string
}) {
    const feedback = useReviewFeedback(`Enter your decision for ${submittingLabName} before submitting.`)
    const decision = useReviewDecision()
    const provider = useReviewFeedbackProvider()
    const { select } = useYjsDecisionMap({
        provider,
        mapName: PROPOSAL_DECISION_MAP_NAME,
        decisions: PROPOSAL_DECISIONS,
        selected: decision.selected,
        onSelect: decision.onSelect,
        onRestore: decision.restore,
    })
    // Captured when the dialog opens, so a peer's later pick cannot change what the reviewer confirms.
    const [confirming, setConfirming] = useState<Decision | null>(null)
    const closeModal = () => setConfirming(null)

    const { submitReview, isSubmitting } = useProposalReviewMutation({
        studyId,
        orgSlug,
        reviewVersion,
    })

    const handleSubmit = async () => {
        const feedbackError = await feedback.onBlur()
        const decisionError = await decision.onBlur()

        if (feedbackError || !feedback.isValid || decisionError || decision.selected === null) {
            scrollToFirstInvalidField(!!feedbackError || !feedback.isValid)
            return
        }

        setConfirming(decision.selected)
    }

    const handleConfirmSubmit = () => {
        if (confirming === null) {
            return
        }
        submitReview(
            { decision: confirming, feedback: feedback.value },
            {
                onError: () => {
                    closeModal()
                    document.getElementById(ACTIONS_BAR_ID)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
                },
            },
        )
    }

    return {
        feedback,
        decision: { ...decision, onSelect: select },
        handleSubmit,
        confirming,
        closeModal,
        handleConfirmSubmit,
        isSubmitting,
    }
}

type ReviewActionsBarProps = {
    study: StudyForReview
    reviewVersion: number
    isSubmitting: boolean
    onSubmit: () => void
}

// A fusion proposal stays in review until every Data Partner has approved it.
function fusionWaitingOn(study: StudyForReview, reviewVersion: number) {
    const decided = new Set(study.fusionProposalDecisions.filter((d) => d.round === reviewVersion).map((d) => d.orgId))
    const hasOwnDecision = !!study.reviewingOrgId && decided.has(study.reviewingOrgId)
    const names = study.fusionParticipants.filter((org) => !decided.has(org.orgId)).map((org) => org.name)
    return { hasOwnDecision, names }
}

const FusionWaitingNotice: FC<{ names: string[] }> = ({ names }) => (
    <Alert color="blue" title="Your organization has approved this proposal" data-testid="fusion-waiting-notice">
        Waiting for a decision from: {names.join(', ')}.
    </Alert>
)

const ReviewActionsBar: FC<ReviewActionsBarProps> = ({ study, reviewVersion, isSubmitting, onSubmit }) => {
    if (isSubmittedProposalReviewStatus(study.status)) {
        return null
    }
    const waiting = fusionWaitingOn(study, reviewVersion)
    if (waiting.hasOwnDecision) return <FusionWaitingNotice names={waiting.names} />

    return (
        <Group justify="flex-end" id={ACTIONS_BAR_ID}>
            <Button onClick={onSubmit} disabled={isSubmitting}>
                Submit decision
            </Button>
        </Group>
    )
}

// Lives inside <ReviewFeedbackProviderShare> so useProposalReview can reach the editor's HocuspocusProvider
// for the decision draft; without the split it would call the hook above its provider and throw.
function ProposalReviewViewContent({ orgSlug, study, priorEntries, reviewVersion }: ProposalReviewViewProps) {
    const { feedback, decision, handleSubmit, confirming, closeModal, handleConfirmSubmit, isSubmitting } =
        useProposalReview({
            orgSlug,
            studyId: study.id,
            reviewVersion,
            submittingLabName: study.submittingLabName,
        })
    const isEditable = !isSubmittedProposalReviewStatus(study.status)

    return (
        <ProposalReviewLayoutView
            header={<StudyPageHeader study={study} step={proposalReviewStep(reviewVersion)} />}
            listener={<ReviewSubmissionListener orgSlug={orgSlug} studyId={study.id} enabled={isEditable} />}
            proposal={
                <ProposalSection
                    study={study}
                    orgSlug={orgSlug}
                    priorEntries={priorEntries}
                    reviewVersion={reviewVersion}
                />
            }
            feedbackAndNotes={<FeedbackAndNotesSection entries={priorEntries} />}
            feedback={
                <ReviewFeedbackSection
                    feedback={feedback}
                    submittingLabName={study.submittingLabName}
                    studyId={study.id}
                    reviewVersion={reviewVersion}
                    fusionOrgId={study.isFusion ? study.reviewingOrgId : null}
                />
            }
            decision={<ReviewDecisionSection decision={decision} study={study} labName={study.submittingLabName} />}
            actions={
                <ReviewActionsBar
                    study={study}
                    reviewVersion={reviewVersion}
                    isSubmitting={isSubmitting}
                    onSubmit={handleSubmit}
                />
            }
            modals={
                <DecisionConfirmationModal
                    decision={confirming}
                    labName={study.submittingLabName}
                    onClose={closeModal}
                    onConfirm={handleConfirmSubmit}
                    isPending={isSubmitting}
                />
            }
        />
    )
}

export function ProposalReviewView(props: ProposalReviewViewProps) {
    const isEditable = !isSubmittedProposalReviewStatus(props.study.status)

    // A new version needs a fresh form, or the last round's decision would seed its draft.
    return (
        <StudyKickOutProvider
            key={props.reviewVersion}
            studyId={props.study.id}
            orgSlug={props.orgSlug}
            editableStatuses={REVIEW_EDITABLE_STATUSES}
            redirectTarget="studyReview"
            enabled={isEditable}
        >
            <ReviewFeedbackProviderShare>
                <ProposalReviewViewContent {...props} />
            </ReviewFeedbackProviderShare>
        </StudyKickOutProvider>
    )
}
