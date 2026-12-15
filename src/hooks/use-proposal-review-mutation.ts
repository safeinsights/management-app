'use client'

import { usePathname, useRouter } from 'next/navigation'

import { useMutation } from '@/common'
import { showToast } from '@/components/toast-notifications'
import { captureException } from '@sentry/nextjs'
import { DECISION_NOTICES, type Decision } from '@/lib/review-decision'
import { pushDecided } from '@/lib/navigation'
import { Routes } from '@/lib/routes'
import { useSubmitOnce } from '@/hooks/use-submit-once'
import { useStudyEvents } from '@/hooks/use-study-events'
import { useTriggerStudyKickOut } from '@/hooks/use-study-status-on-reconnect'
import { submitProposalReviewAction } from '@/server/actions/proposal-review.actions'
import { actionResult } from '@/lib/utils'
import { queryKeys } from '@/lib/query-keys'

export type SubmitReviewArgs = { decision: Decision; feedback: string }

interface UseProposalReviewMutationOptions {
    studyId: string
    orgSlug: string
    reviewVersion: number
}

export function useProposalReviewMutation({ studyId, orgSlug, reviewVersion }: UseProposalReviewMutationOptions) {
    const router = useRouter()
    const pathname = usePathname()
    const { tabId } = useStudyEvents()
    const triggerKickOut = useTriggerStudyKickOut()

    const {
        mutate,
        isPending,
        isSuccess,
        variables: pendingReview,
    } = useMutation({
        mutationFn: async (args: SubmitReviewArgs) =>
            actionResult(
                await submitProposalReviewAction({
                    orgSlug,
                    studyId,
                    reviewVersion,
                    ...args,
                    originTabId: tabId,
                }),
            ),
        invalidates: () => [queryKeys.reviewerOrgStudies(orgSlug)],
        onError: async (err) => {
            captureException(err)
            // A peer may have decided first, and then a retry can never succeed.
            if (await triggerKickOut({ reportFailure: false })) return
            showToast(DECISION_NOTICES.failed)
        },
        onSuccess: () => {
            showToast(DECISION_NOTICES.submitted)

            pushDecided(router, pathname, Routes.studyReview({ orgSlug, studyId }))
        },
    })

    const submitReview = useSubmitOnce(mutate)

    // isPending clears when the action resolves, before the decided page replaces this one.
    return { submitReview, isSubmitting: isPending || isSuccess, pendingReview }
}
