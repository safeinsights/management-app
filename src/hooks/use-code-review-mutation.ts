'use client'

import { usePathname, useRouter } from 'next/navigation'

import { useMutation } from '@/common'
import { showToast } from '@/components/toast-notifications'
import { captureException } from '@sentry/nextjs'
import { DECISION_NOTICES, type CodeDecision } from '@/lib/review-decision'
import { pushDecided } from '@/lib/navigation'
import { Routes } from '@/lib/routes'
import { useSubmitOnce } from '@/hooks/use-submit-once'
import { useStudyEvents } from '@/hooks/use-study-events'
import { useTriggerStudyKickOut } from '@/hooks/use-study-status-on-reconnect'
import { submitCodeReviewDecisionAction } from '@/server/actions/code-review.actions'
import type { CodeReviewCriteria } from '@/hooks/use-code-review-evaluation-map'
import { queryKeys } from '@/lib/query-keys'

export type SubmitCodeReviewArgs = {
    decision: CodeDecision
    feedback: string
    criteria: CodeReviewCriteria
}

interface UseCodeReviewMutationOptions {
    studyId: string
    orgSlug: string
}

export function useCodeReviewMutation({ studyId, orgSlug }: UseCodeReviewMutationOptions) {
    const router = useRouter()
    const pathname = usePathname()
    const { tabId } = useStudyEvents()
    const triggerKickOut = useTriggerStudyKickOut()
    const mutation = useMutation({
        mutationFn: (args: SubmitCodeReviewArgs) =>
            submitCodeReviewDecisionAction({ orgSlug, studyId, ...args, originTabId: tabId }),
        invalidates: () => [queryKeys.reviewerOrgStudies(orgSlug)],
        onError: async (err) => {
            // A peer may have decided first, and then a retry can never succeed. That refusal is
            // expected, so only a failure on an open round goes to Sentry.
            if (await triggerKickOut({ reportFailure: false })) return
            captureException(err)
            showToast(DECISION_NOTICES.failed)
        },
        onSuccess: () => {
            showToast(DECISION_NOTICES.submitted)

            // Not bare /review, which REVIEWER_SCREEN_RULES resolves past this screen.
            pushDecided(router, pathname, Routes.studyReviewCode({ orgSlug, studyId }))
        },
    })

    const { submit: submitReview, isSubmitting } = useSubmitOnce(mutation)

    return { submitReview, isSubmitting, pendingReview: mutation.variables }
}
