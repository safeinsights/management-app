'use client'

import { useCallback, useTransition } from 'react'
import type { Route } from 'next'
import NextLink, { type LinkProps as NextLinkProps } from 'next/link'
import { useRouter } from 'next/navigation'
import { Button, Loader } from '@mantine/core'
import { PlusIcon } from '@phosphor-icons/react/dist/ssr'
import { semanticColor } from '@/theme/tokens'

export function useNewStudyNavigation(href: Route | undefined) {
    const router = useRouter()
    const [isPending, startTransition] = useTransition()

    const onNavigate = useCallback<NonNullable<NextLinkProps<Route>['onNavigate']>>(
        (event) => {
            if (!href) return
            // Cancels the Link's own navigation so the push runs inside our transition and isPending covers it.
            event.preventDefault()
            startTransition(() => router.push(href))
        },
        [href, router],
    )

    return { isPending, onNavigate }
}

type NewStudyButtonProps = {
    href: Route | undefined
    isPending: boolean
    onNavigate?: NextLinkProps<Route>['onNavigate']
    isVisible: boolean
}

export function NewStudyButton({ href, isPending, onNavigate, isVisible }: NewStudyButtonProps) {
    if (!isVisible || !href) return null
    if (isPending) return <PendingNewStudyButton />

    return (
        <Button
            component={NextLink}
            href={href}
            data-testid="new-study"
            onNavigate={onNavigate}
            leftSection={<PlusIcon />}
        >
            New study
        </Button>
    )
}

// A real disabled button rather than a link with its click blocked: a middle click or the context
// menu would still open the href in a new tab.
function PendingNewStudyButton() {
    return (
        <Button
            disabled
            aria-busy
            data-testid="new-study"
            leftSection={<Loader size={14} color={semanticColor('text.disabled')} aria-hidden />}
        >
            New study
        </Button>
    )
}
