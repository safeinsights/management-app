import { useMutation, useQueryClient, type InvalidatedKeys } from '@/common'
import { captureError } from '@/components/errors'
import { showSystemNotification } from '@/components/system-notifications'
import { ActionFailure, UNEXPECTED_ERROR_MESSAGE } from '@/lib/errors'
import { ensureWorkspaceAction } from '@/server/actions/workspaces.actions'
import type { WorkspaceLaunchStatus } from '@/server/coder/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspaceBuildStatus } from './use-workspace-build-status'
import { queryKeys } from '@/lib/query-keys'

const LAUNCH_FAILED_MESSAGE = 'Failed to launch IDE'

// ActionFailure's message is the raw `error` payload, so an opaque one would leak JSON to the user.
const toLaunchError = (err: Error | null): Error | null => {
    if (!err) return null
    if (err instanceof ActionFailure && typeof err.error !== 'string') return new Error(LAUNCH_FAILED_MESSAGE)
    return err
}

// Only a string ActionFailure was worded for the researcher; anything else falls back to the modal's generic text.
const launchFailureReason = (ensureError: Error | null, status: WorkspaceLaunchStatus | undefined): string | null => {
    if (status?.failed) return status.failureMessage
    if (ensureError instanceof ActionFailure && typeof ensureError.error === 'string') {
        return ensureError.error === UNEXPECTED_ERROR_MESSAGE ? null : ensureError.error
    }
    return null
}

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
        // The launch itself succeeded, so this is a caution rather than a failure.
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
    /** Runs once the workspace url arrives, which is when its files exist. */
    onSuccess?: () => void
    /** The keys ensuring the workspace changes, refreshed when the ensure call settles. */
    invalidates?: () => InvalidatedKeys
    /** The shared MicroVM IDE: the click opens /ide/<studyId>, which starts it and redirects. */
    isShared?: boolean
}

interface LaunchOptions {
    /** When true (ctrl-click), open the IDE in the current tab instead of a new window. */
    sameWindow?: boolean
}

interface UseWorkspaceLauncherReturn {
    launchWorkspace: (options?: LaunchOptions) => void
    abandonLaunch: () => void
    isLaunching: boolean
    isCreatingWorkspace: boolean
    error: Error | null
    /** Sentry event id for `error`, quoted to support as the failure modal's Ref. */
    errorEventId: string | null
    /** Why the launch failed, in words for the researcher, or null when only the generic text applies. */
    failureReason: string | null
    clearError: () => void
    status: WorkspaceLaunchStatus | undefined
    lastUpdatedAt: Date | null
    buildLog: string
    agentLog: string
}

export function useWorkspaceLauncher({
    studyId,
    onSuccess,
    invalidates,
    isShared = false,
}: UseWorkspaceLauncherOptions): UseWorkspaceLauncherReturn {
    const queryClient = useQueryClient()

    const [errorEventId, setErrorEventId] = useState<string | null>(null)

    const ensure = useMutation({
        mutationFn: ({ studyId }: { studyId: string }) => ensureWorkspaceAction({ studyId }),
        invalidates,
        // The failure modal is the only surface for a failed launch (OTTER-832), so no toast.
        onError: (err) => setErrorEventId(captureError(err) || null),
    })

    const buildStatus = useWorkspaceBuildStatus({ studyId, enabled: ensure.isSuccess })

    // Latched at click time because the workspace opens asynchronously, after polling resolves.
    const sameWindowRef = useRef(false)

    // OTTER-693: set when the researcher dismisses the launch before it finished. The card requires
    // that a launch they walked away from does not then steal focus with a new tab, and the url can
    // still arrive in the same tick the state is torn down.
    const abandonedRef = useRef(false)

    // Latched to the url so a re-render or StrictMode double-invoke cannot open the tab twice.
    const handledUrlRef = useRef<string | null>(null)
    useEffect(() => {
        const url = buildStatus.url
        if (!url || handledUrlRef.current === url || abandonedRef.current) return

        handledUrlRef.current = url
        const { blocked } = openWorkspace(url, studyId, sameWindowRef.current)
        if (blocked) notifyPopupBlocked(url)
        onSuccess?.()
    }, [buildStatus.url, studyId, onSuccess])

    const reportedErrorRef = useRef<unknown>(null)
    useEffect(() => {
        if (buildStatus.error && reportedErrorRef.current !== buildStatus.error) {
            reportedErrorRef.current = buildStatus.error
            setErrorEventId(captureError(buildStatus.error) || null)
        }
    }, [buildStatus.error])

    const reportedFailureRef = useRef(false)
    useEffect(() => {
        if (buildStatus.failed && !reportedFailureRef.current) {
            reportedFailureRef.current = true
            const err = new Error(buildStatus.reason || LAUNCH_FAILED_MESSAGE)
            setErrorEventId(captureError(err) || null)
        }
    }, [buildStatus.failed, buildStatus.reason])

    const clearError = useCallback(() => {
        ensure.reset()
        handledUrlRef.current = null
        reportedErrorRef.current = null
        reportedFailureRef.current = false
        setErrorEventId(null)
        queryClient.removeQueries({ queryKey: queryKeys.workspaceBuildStatus(studyId) })
    }, [ensure, queryClient, studyId])

    const launchWorkspace = useCallback(
        (options?: LaunchOptions) => {
            // Opened inside the click, so the popup blocker allows it; the new tab waits for the
            // MicroVM itself, so this page shows no progress modal.
            if (isShared) {
                const url = `/ide/${studyId}`
                const { blocked } = openWorkspace(url, studyId, options?.sameWindow ?? false)
                if (blocked) notifyPopupBlocked(url)
                onSuccess?.()
                return
            }
            sameWindowRef.current = options?.sameWindow ?? false
            abandonedRef.current = false
            clearError()
            ensure.mutate({ studyId })
        },
        [clearError, ensure, studyId, isShared, onSuccess],
    )

    /**
     * Gives up on a launch in flight: stops the polling and, via abandonedRef, suppresses the tab
     * even if the workspace finishes provisioning anyway. Navigating away needs no equivalent —
     * unmounting stops the renders that would open it.
     */
    const abandonLaunch = useCallback(() => {
        abandonedRef.current = true
        clearError()
    }, [clearError])

    const statusFailure = buildStatus.failed ? new Error(buildStatus.reason || LAUNCH_FAILED_MESSAGE) : null
    const waitingForWorkspace = ensure.isSuccess && !buildStatus.url && !buildStatus.failed && !buildStatus.error
    const isLaunching = ensure.isPending || waitingForWorkspace

    return {
        launchWorkspace,
        abandonLaunch,
        isLaunching,
        isCreatingWorkspace: ensure.isPending,
        error: toLaunchError(ensure.error || buildStatus.error || statusFailure || null),
        errorEventId,
        failureReason: launchFailureReason(ensure.error, buildStatus.status),
        clearError,
        status: buildStatus.status,
        lastUpdatedAt: buildStatus.lastUpdatedAt,
        buildLog: buildStatus.buildLog,
        agentLog: buildStatus.agentLog,
    }
}
