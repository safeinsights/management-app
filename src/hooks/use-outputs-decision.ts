'use client'

import { useCallback, useState } from 'react'
import { useRouter } from 'next/navigation'
import { captureException } from '@sentry/nextjs'
import { useMutation } from '@/common'
import { DECISION_GROUP_ID, FEEDBACK_INPUT_ID } from '@/components/study/outputs-decision-section'
import {
    hideOutputsDecisionFailure,
    showOutputsDecisionFailure,
} from '@/components/study/outputs-decision-failure-notice'
import { showToast } from '@/components/toast-notifications'
import { countCharactersFromLexical, hasLexicalContent } from '@/lib/lexical'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { buildSharedFiles } from '@/lib/re-wrap-results'
import { DECISION_NOTICES } from '@/lib/review-decision'
import { Routes } from '@/lib/routes'
import { actionResult } from '@/lib/utils'
import { useYjsDecisionMap } from '@/hooks/use-yjs-decision-map'
import { OUTPUTS_DECISION_MAP_NAME } from '@/lib/collaboration-documents'
import { useOutputsReviewFeedbackProvider } from '@/lib/realtime/outputs-review-feedback-provider-context'
import { useTriggerStudyKickOut } from '@/hooks/use-study-status-on-reconnect'
import { useStudyEvents } from '@/hooks/use-study-events'
import { useSubmitOnce } from '@/hooks/use-submit-once'
import {
    OUTPUTS_DECISION_ERRORS,
    OUTPUTS_DECISIONS,
    OUTPUTS_FEEDBACK_MAX_CHARACTERS,
    type OutputsDecision,
} from '@/lib/outputs-review'
import type { JobFileInfo } from '@/lib/types'
import { submitOutputsDecisionAction } from '@/server/actions/study-job.actions'
import { queryKeys } from '@/lib/query-keys'

type UseOutputsDecisionOptions = {
    orgSlug: string
    studyId: string
    jobId: string
    labName: string
    decryptedFiles: JobFileInfo[]
}

// Visual/DOM order, which is what "focus the first flagged field" means to the user.
const FIELD_ORDER = [FEEDBACK_INPUT_ID, DECISION_GROUP_ID]

export function useOutputsDecision({ orgSlug, studyId, jobId, labName, decryptedFiles }: UseOutputsDecisionOptions) {
    const router = useRouter()
    // Distinguishes this tab from the same reviewer's other tabs, which are peers, not the author.
    const { tabId } = useStudyEvents()
    // The editor's own provider answers whether the feedback reached the service.
    const provider = useOutputsReviewFeedbackProvider()
    const triggerKickOut = useTriggerStudyKickOut()

    // The feedback lives in the collaborative document, so it is safe once the editor service has
    // taken every local change. With no provider it exists only on this screen.
    const isFeedbackSaved = () => provider !== null && provider.unsyncedChanges === 0

    const [feedback, setFeedback] = useState('')
    const [selected, setSelected] = useState<OutputsDecision | null>(null)
    // The feedback restores itself from the collaborative document; the radio needs this (OTTER-758).
    const { select } = useYjsDecisionMap({
        provider,
        mapName: OUTPUTS_DECISION_MAP_NAME,
        decisions: OUTPUTS_DECISIONS,
        selected,
        onSelect: setSelected,
        onRestore: setSelected,
    })
    // Not raised on blur: the message inserts a line that shifts "Submit decision" between
    // mousedown and mouseup, so the click misses and the reviewer has to click twice.
    const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false)
    // One nullable value rather than an open flag beside the selection, so "open with nothing
    // chosen" cannot be represented.
    const [confirming, setConfirming] = useState<OutputsDecision | null>(null)

    // Through the shared counter so the displayed count and the rule gating it cannot disagree
    // (OTTER-737).
    const characterCount = countCharactersFromLexical(feedback)
    const isEmpty = !hasLexicalContent(feedback)
    const isOverLimit = characterCount > OUTPUTS_FEEDBACK_MAX_CHARACTERS

    // Over-limit reports immediately because the counter is already live; emptiness waits for a
    // submit attempt.
    const resolveFeedbackError = () => {
        if (isOverLimit) return OUTPUTS_DECISION_ERRORS.feedbackTooLong
        if (hasAttemptedSubmit && isEmpty) return OUTPUTS_DECISION_ERRORS.feedbackEmpty(labName)
        return undefined
    }

    const feedbackError = resolveFeedbackError()
    const decisionError = hasAttemptedSubmit && selected === null ? OUTPUTS_DECISION_ERRORS.decisionMissing : undefined

    const mutation = useMutation({
        mutationFn: async (decision: OutputsDecision) => {
            // Only the sharing branch re-wraps; buildSharedFiles would throw on a missing AES key.
            const sharedFiles = decision === 'share-outputs' ? await buildSharedFiles(studyId, decryptedFiles) : []

            return actionResult(
                await submitOutputsDecisionAction({
                    orgSlug,
                    studyJobId: jobId,
                    decision,
                    feedback,
                    sharedFiles,
                    originTabId: tabId,
                }),
            )
        },
        invalidates: () => [queryKeys.reviewerOrgStudies(orgSlug)],
        onMutate: hideOutputsDecisionFailure,
        onError: async (error) => {
            setConfirming(null)

            // A peer may have decided while this submit was in flight, which closes the round for
            // everyone and makes a retry impossible. Reconcile against the job before blaming the
            // submit, and never replay the mutation. Quiet, because this screen answers a failed
            // check with its own wording below, which names what a reload costs the reviewer.
            // That refusal is expected, so it does not go to Sentry.
            if (await triggerKickOut({ reportFailure: false })) return

            // Not reportMutationError: that appends a Sentry reference to copy the card specifies
            // exactly, and an action id is not something the reviewer can act on.
            captureException(error)
            showOutputsDecisionFailure({ error, isSaved: isFeedbackSaved() })
        },
        onSuccess: () => {
            showToast(DECISION_NOTICES.submitted)
            setConfirming(null)

            // The action's refresh() re-runs the server components in its own response, which
            // unmounts the decrypted form so no plaintext stays on screen.
            router.push(Routes.studyReview({ orgSlug, studyId }))
        },
    })

    const { submit, isSubmitting } = useSubmitOnce(mutation)

    const attemptSubmit = useCallback(() => {
        setHasAttemptedSubmit(true)

        const invalid: Record<string, boolean> = {
            [FEEDBACK_INPUT_ID]: isEmpty || isOverLimit,
            [DECISION_GROUP_ID]: selected === null,
        }

        if (focusFirstInvalid(FIELD_ORDER, (fieldId) => invalid[fieldId])) return

        setConfirming(selected)
    }, [isEmpty, isOverLimit, selected])

    const confirmSubmit = useCallback(() => {
        if (confirming) submit(confirming)
    }, [confirming, submit])

    return {
        feedback,
        onFeedbackChange: setFeedback,
        feedbackError,
        characterCount,
        selected,
        onSelect: select,
        decisionError,
        confirming,
        closeModal: () => setConfirming(null),
        attemptSubmit,
        confirmSubmit,
        // onSuccess closes the modal, so this keeps Submit decision from reopening it before the page
        // leaves, where the guard would silently drop the confirm.
        isSubmitting,
    }
}
