import { showSystemNotification } from '@/components/system-notifications'
import { useCallback } from 'react'
import { Routes } from '@/lib/routes'

const openWorkspace = (url: string, studyId: string, sameWindow: boolean): { blocked: boolean } => {
    // sameWindow keeps the workspace in one Playwright page context and dodges the popup blocker.
    const target = sameWindow ? '_self' : `ide-for-study-${studyId}`
    const newWindow = window.open(url, target)
    const blocked = !newWindow || newWindow.closed || typeof newWindow.closed === 'undefined'
    return { blocked }
}

const notifyPopupBlocked = (url: string) => {
    // Keyed by url so a second blocked launch cannot replace a link the researcher has not used.
    showSystemNotification({
        id: `popup-blocked:${url}`,
        // The launch itself goes ahead in that tab, so this is a caution rather than a failure.
        color: 'yellow',
        title: 'Popup blocked',
        message: (
            <a href={url} target="_blank" rel="noopener noreferrer">
                Click here to open your workspace
            </a>
        ),
    })
}

interface UseWorkspaceLauncherOptions {
    studyId: string
    /** Runs once the IDE tab is opened. */
    onSuccess?: () => void
}

interface LaunchOptions {
    /** When true (ctrl-click), open the IDE in the current tab instead of a new window. */
    sameWindow?: boolean
}

/**
 * Opens /ide/<studyId> during the click, so the popup blocker allows it. That tab starts the study's
 * shared MicroVM and then becomes the IDE, so this page shows no progress of its own.
 */
export function useWorkspaceLauncher({ studyId, onSuccess }: UseWorkspaceLauncherOptions) {
    const launchWorkspace = useCallback(
        (options?: LaunchOptions) => {
            const url = Routes.ide({ studyId })
            const { blocked } = openWorkspace(url, studyId, options?.sameWindow ?? false)
            if (blocked) notifyPopupBlocked(url)
            onSuccess?.()
        },
        [studyId, onSuccess],
    )

    return { launchWorkspace }
}
