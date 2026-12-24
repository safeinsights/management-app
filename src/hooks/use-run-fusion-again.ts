'use client'

import { useState } from 'react'
import { useMutation } from '@/common'
import { reportMutationError } from '@/components/errors'
import { showToast } from '@/components/toast-notifications'
import { useStudyEvents } from '@/hooks/use-study-events'
import { useSubmitOnce } from '@/hooks/use-submit-once'
import { queryKeys } from '@/lib/query-keys'
import { actionResult } from '@/lib/utils'
import { runFusionAgainAction } from '@/server/actions/study-job.actions'

export function useRunFusionAgain({ orgSlug, jobId }: { orgSlug: string; jobId: string }) {
    const { tabId } = useStudyEvents()
    const [isConfirming, setIsConfirming] = useState(false)

    const mutation = useMutation({
        mutationFn: async () => actionResult(await runFusionAgainAction({ studyJobId: jobId, originTabId: tabId })),
        invalidates: () => [queryKeys.reviewerOrgStudies(orgSlug)],
        onError: (error) => {
            setIsConfirming(false)
            reportMutationError('The code could not be run again')(error)
        },
        // The action re-renders this page as the new run's progress, which takes the button away.
        onSuccess: () => {
            setIsConfirming(false)
            showToast({ category: 'success', title: 'Code is running again', message: 'This page shows its progress.' })
        },
    })
    const { submit, isSubmitting } = useSubmitOnce(mutation)

    return {
        isConfirming,
        isSubmitting,
        open: () => setIsConfirming(true),
        close: () => setIsConfirming(false),
        confirm: () => submit(),
    }
}
