'use client'

import { usePathname } from 'next/navigation'
import { ReactNode } from 'react'
import { Routes } from '@/lib/routes'
import { ActivityContext } from '../activity-context'
import { FocusedLayoutShellView } from './focused-layout-shell-view'

type Props = {
    children: ReactNode
}

export function FocusedLayoutShell({ children }: Props) {
    const pathname = usePathname()
    const isSignInFlow = pathname.startsWith(Routes.accountSignin) || pathname.startsWith(Routes.accountResetPassword)

    return (
        <FocusedLayoutShellView isSignInFlow={isSignInFlow} activityContext={<ActivityContext />}>
            {children}
        </FocusedLayoutShellView>
    )
}
