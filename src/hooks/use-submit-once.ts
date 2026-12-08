'use client'

import { useCallback, useRef } from 'react'

import { type UseMutateFunction } from '@/common'

type SubmittableMutation<TData, TVariables> = {
    mutate: UseMutateFunction<TData, Error, TVariables>
    isPending: boolean
    isSuccess: boolean
}

// The lock never releases after a success, so the host must unmount on success: one in a layout or a
// provider that outlives the page drops every later submit. isPending flips only on the next render,
// so both clicks of a double-click would get past it, and it clears before the next page replaces this one.
export function useSubmitOnce<TData, TVariables>({
    mutate,
    isPending,
    isSuccess,
}: SubmittableMutation<TData, TVariables>) {
    const isLocked = useRef(false)

    const submit = useCallback<typeof mutate>(
        (variables, options) => {
            if (isLocked.current) return
            isLocked.current = true
            mutate(variables, {
                ...options,
                onError: (...args) => {
                    isLocked.current = false
                    options?.onError?.(...args)
                },
            })
        },
        [mutate],
    )

    return { submit, isSubmitting: isPending || isSuccess }
}
