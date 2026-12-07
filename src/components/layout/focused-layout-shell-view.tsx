import { Anchor, AppShell, AppShellHeader, AppShellMain, Center, Group } from '@mantine/core'
import type { Route } from 'next'
import Link from 'next/link'
import { MAIN_CONTENT_PROPS, SIDENAV_BG } from '@/lib/constants'
import { Routes } from '@/lib/routes'
import { type ReactNode } from 'react'
import { AppFooter } from './app-footer'
import { SafeInsightsLogo } from './svg/si-logo'

// Session-free so it renders in isolation; ./focused-layout-shell wires up the real hooks.
export type FocusedLayoutShellViewProps = {
    children: ReactNode
    isSignInFlow?: boolean
    activityContext?: ReactNode
}

function HeaderLogo({ isSignInFlow }: { isSignInFlow: boolean }) {
    const logo = <SafeInsightsLogo width={250} height={54} />
    if (!isSignInFlow) return logo

    return (
        <Anchor
            component={Link}
            href={`${Routes.accountSignin}?restart=true` as Route}
            aria-label="SafeInsights, restart sign-in"
            display="flex"
        >
            {logo}
        </Anchor>
    )
}

export function FocusedLayoutShellView({
    children,
    isSignInFlow = false,
    activityContext,
}: FocusedLayoutShellViewProps) {
    return (
        <AppShell header={{ height: 70 }} footer={{ height: 60 }}>
            {activityContext}

            <AppShellHeader bg={SIDENAV_BG} withBorder={false}>
                <Group h="100%" p="md">
                    <HeaderLogo isSignInFlow={isSignInFlow} />
                </Group>
            </AppShellHeader>

            <AppShellMain {...MAIN_CONTENT_PROPS} bg={SIDENAV_BG} display="flex" px="md">
                <Center flex={1}>{children}</Center>
            </AppShellMain>
            <AppFooter isDark />
        </AppShell>
    )
}
