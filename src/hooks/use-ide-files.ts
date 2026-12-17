import { useMutation, useQuery } from '@/common'
import { useCallback, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Routes } from '@/lib/routes'
import { reportMutationError } from '@/components/errors'
import { ActionFailure, errorToString, extractActionFailure } from '@/lib/errors'
import { captureException } from '@sentry/nextjs'
import { downloadBlob } from '@/lib/download-blob'
import type { SaveStatusValue } from '@/components/save-status'
import { NO_CHANGES_MESSAGE, SELECT_MAIN_FILE_MESSAGE } from '@/components/study/submit-code-error'
import { showUploadFailed, showUploadSucceeded } from '@/components/study/upload-notifications'
import { showToast } from '@/components/toast-notifications'
import { useUploadQueue } from './use-upload-queue'
import { useIdeOwnership } from './use-ide-ownership'
import { useMainFile } from './use-main-file'
import { useWorkspaceLauncher } from './use-workspace-launcher'
import { useWorkspaceFiles, type WorkspaceFileInfo } from './use-workspace-files'
import {
    uploadWorkspaceFileAction,
    deleteWorkspaceFileAction,
    readWorkspaceFileAction,
    recordWorkspaceFileEditAction,
} from '@/server/actions/workspace-files.actions'
import { submitStudyCodeAction } from '@/server/actions/study-code.actions'
import { getLastSubmissionInfoAction, getStarterCodeInfoAction } from '@/server/actions/workspaces.actions'
import { queryKeys } from '@/lib/query-keys'
import { useStudyEvents } from '@/hooks/use-study-events'
import { useSubmitOnce } from '@/hooks/use-submit-once'
import type { FusionSourceCode } from '@/hooks/use-fusion-source-code'

/** The Figma toast's wording for a request that failed rather than a file that was too big. */
const UPLOAD_RETRY_MESSAGE = 'Check your connection and try again.'

const SUBMIT_SUCCESS_TITLE = 'Code submitted.'
const SUBMIT_ERROR_TITLE = 'Code could not be submitted.'
const WORK_IS_SAVED = 'Your work is saved.'
const SUBMIT_ERROR_MESSAGE = `${WORK_IS_SAVED} Try again.`

// "Try again" would send the researcher back at something that cannot succeed until they act, so a
// refusal names itself. An unexpected failure stays on the design's copy rather than leaking it.
const submitErrorMessage = (error: unknown) => {
    const failure = extractActionFailure(error)
    if (!failure || typeof failure === 'string') return SUBMIT_ERROR_MESSAGE

    return `${errorToString(error)}. ${WORK_IS_SAVED}`
}

interface UseIDEFilesOptions {
    studyId: string
    onSubmitSuccess?: () => void
    /** Lets the page close its confirmation and bring the submit button back into view. */
    onSubmitError?: () => void
    /** A fusion study's other sides, submitted together with the study's own code. */
    fusion?: Pick<FusionSourceCode, 'submission' | 'disabledReason'>
}

type LastJobInfo = {
    createdAt: string
    mainFileName: string | null
    fileNames: string[]
}

function hasChangedSinceLastJob(
    workspaceFiles: WorkspaceFileInfo[],
    mainFile: string,
    lastJob: LastJobInfo | null | undefined,
): boolean {
    if (!lastJob) return false

    const jobCreatedAt = new Date(lastJob.createdAt).getTime()
    const filesModified = workspaceFiles.some((f) => new Date(f.mtime).getTime() > jobCreatedAt)
    if (filesModified) return true

    // An empty fileNames marks a baseline job rather than a real submission.
    if (lastJob.fileNames.length > 0) {
        if (lastJob.mainFileName && mainFile !== lastJob.mainFileName) return true

        const currentNames = workspaceFiles.map((f) => f.name).sort()
        const previousNames = [...lastJob.fileNames].sort()
        if (currentNames.length !== previousNames.length) return true
        if (currentNames.some((name, i) => name !== previousNames[i])) return true
    }

    return false
}

export function useIDEFiles({ studyId, onSubmitSuccess, onSubmitError, fusion }: UseIDEFilesOptions) {
    const router = useRouter()
    const { tabId } = useStudyEvents()

    const [viewingFile, setViewingFile] = useState<{ name: string; contents: ArrayBuffer } | null>(null)
    // OTTER-558: `filesChanged` cannot drive the resubmit footer's Cancel toggle, because it
    // compares mtimes and is already true on load.
    const [userEditedFiles, setUserEditedFiles] = useState(false)
    // Null until something has actually been persisted, so the save indicator starts idle rather
    // than claiming a page nobody has touched is saved.
    const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null)

    const { canEditInIde, isIdeClaimed, ideOwnerName } = useIdeOwnership(studyId)

    const workspace = useWorkspaceFiles({ studyId, enabled: true, refetchInterval: 15000 })

    const {
        launchWorkspace,
        abandonLaunch,
        isLaunching: isLaunchingWorkspace,
        isCreatingWorkspace,
        error: launchError,
        errorEventId: launchErrorEventId,
        failureReason: launchFailureReason,
        clearError: clearLaunchError,
        status: launchStatus,
        lastUpdatedAt: launchLastUpdatedAt,
        buildLog: launchBuildLog,
        agentLog: launchAgentLog,
    } = useWorkspaceLauncher({
        studyId,
        // The launch claims the IDE and opens the round's job; a new round also stamps the study opened.
        invalidates: () => [
            queryKeys.ideOwner(studyId),
            queryKeys.lastJob(studyId),
            queryKeys.studyTables(),
            queryKeys.navUnreadAll(),
        ],
        // The workspace files exist only once its url arrives, after the launch call settles.
        onSuccess: workspace.refetch,
    })

    const { data: lastJob } = useQuery({
        queryKey: queryKeys.lastJob(studyId),
        queryFn: () => getLastSubmissionInfoAction({ studyId }),
    })

    const { data: starterCodeInfo } = useQuery({
        queryKey: queryKeys.starterCodeInfo(studyId),
        queryFn: () => getStarterCodeInfoAction({ studyId }),
    })

    const fileNames = useMemo(() => workspace.files.map((f) => f.name), [workspace.files])
    const previousMainFile = lastJob?.mainFileName ?? null

    const onMainFileSaved = useCallback(() => setLastSavedAt(new Date()), [])
    const {
        mainFile,
        selectMainFile,
        forgetFile: forgetMainFile,
        isSaving: isSavingMainFile,
    } = useMainFile({ studyId, fileNames, previousMainFile, onSaved: onMainFileSaved })

    const filesChanged = useMemo(
        () => hasChangedSinceLastJob(workspace.files, mainFile, lastJob),
        [workspace.files, mainFile, lastJob],
    )

    /**
     * OTTER-693: badges only the pre-loaded template. The copy backdates its mtime, so an untouched
     * template sits at or before the round job's createdAt. No job (null, not still loading) means
     * no launch or upload yet, so nothing has touched it (OTTER-698).
     */
    const templateFileNames = useMemo(() => {
        const templateName = starterCodeInfo?.templateFileName
        if (!templateName || lastJob === undefined) return []

        const baselineAt = lastJob ? new Date(lastJob.createdAt).getTime() : Infinity
        return workspace.files
            .filter((f) => f.name === templateName && new Date(f.mtime).getTime() <= baselineAt)
            .map((f) => f.name)
    }, [starterCodeInfo, lastJob, workspace.files])

    const isLaunching = isLaunchingWorkspace || isCreatingWorkspace
    const showEmptyState = fileNames.length === 0 && !workspace.isLoading && !userEditedFiles
    /**
     * Why a submit would be refused, or null when it would go through. OTTER-647: the main file has
     * no field to blur, being a star, so its reason is named here rather than through useField.
     */
    const submitDisabledReason = (() => {
        if (fileNames.length === 0) return NO_CHANGES_MESSAGE
        if (mainFile === '') return SELECT_MAIN_FILE_MESSAGE
        if (fusion?.disabledReason) return fusion.disabledReason
        if (!filesChanged) return NO_CHANGES_MESSAGE
        return null
    })()

    // Derived, so the button state and the message it explains cannot drift apart.
    const canSubmit = submitDisabledReason === null

    const setMainFile = useCallback(
        (fileName: string) => {
            setUserEditedFiles(true)
            selectMainFile(fileName)
        },
        [selectMainFile],
    )

    const deleteMutation = useMutation({
        mutationFn: (fileName: string) => deleteWorkspaceFileAction({ studyId, fileName }),
        invalidates: () => [queryKeys.workspaceFiles(studyId)],
        onSuccess: () => setLastSavedAt(new Date()),
        onError: reportMutationError('Failed to delete file'),
    })

    const removeFile = useCallback(
        (fileName: string) => {
            forgetMainFile(fileName)
            setUserEditedFiles(true)
            deleteMutation.mutate(fileName)
        },
        [deleteMutation, forgetMainFile],
    )

    const viewFile = useCallback(
        async (fileName: string) => {
            const result = await readWorkspaceFileAction({ studyId, fileName })
            if ('error' in result) {
                reportMutationError('Failed to read file')(new ActionFailure(result.error, result.eventId))
                return
            }
            setViewingFile({ name: result.fileName, contents: result.contents })
        },
        [studyId],
    )

    const closeFileViewer = useCallback(() => setViewingFile(null), [])

    // Recorded before launching so Last activity reflects the pencil even if the launch then fails.
    const { mutate: recordFileEdit } = useMutation({
        mutationFn: (fileName: string) => recordWorkspaceFileEditAction({ studyId, fileName }),
        invalidates: () => [queryKeys.workspaceFiles(studyId)],
        // Reported, and the launch still goes ahead: a permission denial or a DB failure must not
        // vanish along with the Last activity row.
        onError: reportMutationError('Failed to record file edit'),
        onSettled: () => launchWorkspace(),
    })
    const editFileInIde = useCallback((fileName: string) => recordFileEdit(fileName), [recordFileEdit])

    // Reuses the same read as the viewer rather than a download route: workspace files live on disk
    // under the study's coder path, not in S3, so there is nothing to link to (OTTER-693).
    const downloadFile = useCallback(
        async (fileName: string) => {
            const result = await readWorkspaceFileAction({ studyId, fileName })
            if ('error' in result) {
                reportMutationError('Failed to download file')(new ActionFailure(result.error, result.eventId))
                return
            }
            downloadBlob(result.fileName, new Blob([result.contents]))
        },
        [studyId],
    )

    // OTTER-693 reports each file's outcome separately, so one bad file no longer abandons the batch.
    const uploadMutation = useMutation({
        mutationFn: async (filesToUpload: File[]) => {
            let uploaded = 0
            for (const file of filesToUpload) {
                const result = await uploadWorkspaceFileAction({ studyId, file })
                if ('error' in result) {
                    showUploadFailed(file.name, UPLOAD_RETRY_MESSAGE)
                    continue
                }
                uploaded++
                showUploadSucceeded(file.name)
            }
            return uploaded
        },
        // Per-file failures no longer reject, so the count is the only thing that says whether
        // anything was actually kept. onError still fires for transport-level failures.
        invalidates: () => [queryKeys.workspaceFiles(studyId), queryKeys.lastJob(studyId)],
        onSuccess: (uploaded) => {
            if (uploaded > 0) setLastSavedAt(new Date())
        },
        onError: reportMutationError('Failed to upload files'),
    })

    const startUpload = useCallback(
        (filesToUpload: File[]) => {
            setUserEditedFiles(true)
            uploadMutation.mutate(filesToUpload)
        },
        [uploadMutation],
    )

    const { uploadFiles, pendingDuplicate, resolveDuplicate } = useUploadQueue({
        existingNames: fileNames,
        startUpload,
    })

    /**
     * Everything this page can change — uploading, deleting, picking the main file — persists on
     * the spot, so the indicator reports on all three rather than on a form.
     */
    const isSavingChanges = uploadMutation.isPending || deleteMutation.isPending || isSavingMainFile
    const saveStatus: SaveStatusValue = isSavingChanges ? 'saving' : lastSavedAt ? 'saved' : 'idle'

    const submitMutation = useMutation({
        mutationFn: () =>
            submitStudyCodeAction({
                studyId,
                mainFileName: mainFile,
                fileNames,
                fusionSources: fusion?.submission,
                originTabId: tabId,
            }),
        invalidates: () => [
            queryKeys.researcherOrgStudiesAll(),
            queryKeys.researcherUserStudies(),
            queryKeys.userOrgs(),
            queryKeys.workspaceFiles(studyId),
            queryKeys.lastJob(studyId),
            queryKeys.fusionSourceFiles(studyId),
        ],
        onSuccess: () => {
            showToast({ category: 'success', title: SUBMIT_SUCCESS_TITLE })

            if (onSubmitSuccess) {
                onSubmitSuccess()
            } else {
                router.push(Routes.dashboard)
            }
        },
        onError: (error: unknown) => {
            // The wording can promise the work is safe because uploads, deletions and the main-file
            // choice all persist as they happen — only the submission failed.
            captureException(error)
            showToast({ category: 'error', title: SUBMIT_ERROR_TITLE, message: submitErrorMessage(error) })
            onSubmitError?.()
        },
    })

    const { submit: submitOnce, isSubmitting: isDirectSubmitting } = useSubmitOnce(submitMutation)

    // No file check here: the confirmation only opens when submitDisabledReason is null, and
    // submitStudyCodeAction rejects an empty list or a main file that is not in it.
    const submitDirectly = useCallback(() => {
        submitOnce()
    }, [submitOnce])

    return {
        launchWorkspace,
        isLaunching,
        abandonLaunch,
        launchError,
        launchErrorEventId,
        launchFailureReason,
        clearLaunchError,
        launchStatus,
        launchLastUpdatedAt,
        launchBuildLog,
        launchAgentLog,

        isLoadingFiles: workspace.isLoading,
        showEmptyState,
        lastModified: workspace.lastModified,

        files: fileNames,
        fileDetails: workspace.files,
        jobCreatedAt: lastJob?.createdAt ?? null,
        mainFile,
        setMainFile,
        removeFile,
        viewFile,
        downloadFile,
        editFileInIde,
        viewingFile,
        closeFileViewer,

        canEditInIde,
        isIdeClaimed,
        ideOwnerName,
        uploadFiles,
        pendingDuplicate,
        resolveDuplicate,
        isUploading: uploadMutation.isPending,
        saveStatus,
        isDeleting: deleteMutation.isPending,

        canSubmit,
        submitDisabledReason,
        submitDirectly,
        isDirectSubmitting,

        filesChanged,
        userEditedFiles,

        starterFiles: starterCodeInfo?.starterFiles ?? [],
        templateFileNames,
    }
}

/**
 * Lives here rather than beside any one consumer: the study-code card and the files block it
 * renders both take the whole hook return, and importing the type from either of them would
 * close a cycle between the two.
 */
export type StudyCodeIDE = ReturnType<typeof useIDEFiles>
