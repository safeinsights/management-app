'use client'

import { useCallback, useTransition, type MouseEvent } from 'react'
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

// An anchor cannot be `disabled`, so a pending click is swallowed here instead.
const preventWhilePending = (isPending: boolean) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (isPending) event.preventDefault()
}

type NewStudyButtonProps = {
    href: Route | undefined
    isPending: boolean
    onNavigate?: NextLinkProps<Route>['onNavigate']
    isVisible: boolean
}

export function NewStudyButton({ href, isPending, onNavigate, isVisible }: NewStudyButtonProps) {
    if (!isVisible || !href) return null

    return (
        <Button
            component={NextLink}
            href={href}
            data-testid="new-study"
            onNavigate={onNavigate}
            onClick={preventWhilePending(isPending)}
            data-disabled={isPending || undefined}
            aria-disabled={isPending || undefined}
            aria-busy={isPending || undefined}
            leftSection={
                isPending ? <Loader size={14} color={semanticColor('text.disabled')} aria-hidden /> : <PlusIcon />
            }
        >
            New study
        </Button>
    )
}
