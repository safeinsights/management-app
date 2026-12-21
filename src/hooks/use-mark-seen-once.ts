import { useEffect, useRef } from 'react'
import { useMutation } from '@/common'

/**
 * Records that a once-per-user notice has now been shown, so the next visit collapses or omits it.
 * Fires on mount rather than on interaction, so someone who scrolls straight past still meets it
 * only once. The ref keeps a re-render from writing a second audit row.
 */
export function useMarkSeenOnce(isFirstVisit: boolean, markSeen: () => Promise<unknown>) {
    const { mutate } = useMutation({ mutationFn: markSeen })
    const hasMarked = useRef(false)

    useEffect(() => {
        if (!isFirstVisit || hasMarked.current) return

        hasMarked.current = true
        mutate()
    }, [isFirstVisit, mutate])
}
