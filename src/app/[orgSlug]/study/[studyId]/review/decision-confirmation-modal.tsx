import { type FC, type ReactNode, useState } from 'react'
import { type ConfirmVariant, SubmitConfirmationModal } from '@/components/modals/submit-confirmation-modal'
import { OrgName } from '@/components/study/org-name'
import type { Decision } from '@/lib/review-decision'

export type DecisionModalConfig = {
    title: string
    body: (labName: string) => ReactNode
    confirmLabel: string
    variant: ConfirmVariant
}

export type DecisionModalContent = Record<Decision, DecisionModalConfig>

export const DECISION_MODAL_CONTENT: DecisionModalContent = {
    approve: {
        title: 'Approve proposal?',
        body: (lab) => (
            <>
                Your approval and feedback will be sent to <OrgName>{lab}</OrgName>. You will not be able to make
                changes after approving.
            </>
        ),
        confirmLabel: 'Approve proposal',
        variant: 'default',
    },
    'needs-clarification': {
        title: 'Request revision?',
        body: (lab) => (
            <>
                Your feedback will be sent to <OrgName>{lab}</OrgName> so they can update and resubmit. You&apos;ll be
                notified when the revised proposal is ready for review.
            </>
        ),
        confirmLabel: 'Request revision',
        variant: 'default',
    },
    reject: {
        title: 'Decline proposal?',
        body: (lab) => (
            <>
                Your decision and feedback will be sent to <OrgName>{lab}</OrgName>. Declining ends this study and
                cannot be undone.
            </>
        ),
        confirmLabel: 'Decline and end study',
        variant: 'error',
    },
}

// Code review offers only the first two, but the map stays total over Decision (OTTER-650 removed
// reject from code review) so a future third option cannot fall through to proposal copy.
export const CODE_DECISION_MODAL_CONTENT: DecisionModalContent = {
    approve: {
        title: 'Approve code?',
        body: (lab) => (
            <>
                Your approval and feedback will be sent to <OrgName>{lab}</OrgName>. You will not be able to make
                changes after approving.
            </>
        ),
        confirmLabel: 'Approve code',
        variant: 'default',
    },
    'needs-clarification': {
        title: 'Request revision?',
        body: (lab) => (
            <>
                Your feedback will be sent to <OrgName>{lab}</OrgName> so they can update their code and resubmit.
                You&apos;ll be notified when the revised code is ready for review.
            </>
        ),
        confirmLabel: 'Request revision',
        variant: 'default',
    },
    reject: {
        title: 'Decline code?',
        body: (lab) => (
            <>
                Your decision and feedback will be sent to <OrgName>{lab}</OrgName>. Declining ends this study and
                cannot be undone.
            </>
        ),
        confirmLabel: 'Decline and end study',
        variant: 'error',
    },
}

type DecisionConfirmationModalProps = {
    /** null is the closed state; a separate `isOpen` flag could disagree with it. */
    decision: Decision | null
    labName: string
    onClose: () => void
    onConfirm: () => void
    isPending: boolean
    /** The proposal copy by default; the code review passes its own. */
    content?: DecisionModalContent
}

// Stays mounted while closed: returning null would unmount ModalBase, which owns `useFocusReturn`,
// so focus would never return to Submit decision.
export const DecisionConfirmationModal: FC<DecisionConfirmationModalProps> = ({
    decision,
    labName,
    onClose,
    onConfirm,
    isPending,
    content = DECISION_MODAL_CONTENT,
}) => {
    // Adjusted during render, not in an effect, so the dialog never shows the previous decision's text for a frame.
    const [shown, setShown] = useState<Decision>(decision ?? 'approve')
    if (decision && decision !== shown) setShown(decision)

    const config = content[shown]

    return (
        <SubmitConfirmationModal
            isOpen={decision !== null}
            onClose={onClose}
            onConfirm={onConfirm}
            isSubmitting={isPending}
            title={config.title}
            body={config.body(labName)}
            confirmLabel={config.confirmLabel}
            confirmLoadingLabel="Submitting"
            variant={config.variant}
        />
    )
}
