'use client'

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { type UseFormReturnType } from '@mantine/form'
import { type HocuspocusProvider, type HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { showToast } from '@/components/toast-notifications'
import { useMutation } from '@/common'
import {
    CODE_SUBMIT_FAILURE_TITLE,
    CODE_SUBMIT_SUCCESS_TITLE,
    reportSubmissionFailure,
    showIdeChangesMissing,
} from '@/contexts/proposal/hooks/submission-toasts'
import { queryKeys } from '@/lib/query-keys'
import { Routes } from '@/lib/routes'
import { RESUBMIT_CODE_BUTTON_ID, type ResubmitNoteValue } from '@/schema/resubmission-note'
import { resubmitStudyCodeAction, saveCodeResubmissionNoteDraftAction } from '@/server/actions/study-code.actions'
import { useCodeSubmissionPresence, type CodeSubmissionPresence } from '@/hooks/use-code-submission-presence'
import { useStudyEvents } from '@/hooks/use-study-events'
import { useResubmissionNoteDraft } from '@/hooks/use-resubmission-note-draft'
import { useYjsWebsocket } from '@/lib/realtime/yjs-websocket-context'
import { useSubmitOnce } from '@/hooks/use-submit-once'

interface EditCodeResubmitContextValue {
    studyId: string
    orgName: string
    noteForm: UseFormReturnType<ResubmitNoteValue>
    saveDraft: () => Promise<boolean>
    isSaving: boolean
    lastSavedAt: Date | null
    /** False when the submit did not start: the note is invalid or not synced with the shared draft. */
    resubmit: (args: { mainFileName: string }) => boolean
    isSubmitting: boolean
    /** True until the note holds the shared draft; a submit before that would send a stale note. */
    isAwaitingSavedNote: boolean
    publishNoteProvider: (provider: HocuspocusProvider | null) => void
    presence: CodeSubmissionPresence
    websocketProvider: HocuspocusProviderWebsocket | null
}

const EditCodeResubmitContext = createContext<EditCodeResubmitContextValue | null>(null)

export function useEditCodeResubmit(): EditCodeResubmitContextValue {
    const ctx = useContext(EditCodeResubmitContext)
    if (!ctx) throw new Error('useEditCodeResubmit must be used within EditCodeResubmitProvider')
    return ctx
}

interface EditCodeResubmitProviderProps {
    children: ReactNode
    studyId: string
    orgName: string
    initialNote: string
}

export function EditCodeResubmitProvider({ children, studyId, orgName, initialNote }: EditCodeResubmitProviderProps) {
    const router = useRouter()
    const { orgSlug } = useParams<{ orgSlug: string }>()
    const presence = useCodeSubmissionPresence(studyId)
    const { tabId } = useStudyEvents()
    const websocketProvider = useYjsWebsocket()
    const {
        noteForm,
        saveDraft,
        isSaving,
        lastSavedAt,
        readNote,
        markNoteSubmitted,
        isAwaitingSavedNote,
        canSubmitNote,
        publishNoteProvider,
    } = useResubmissionNoteDraft({ studyId, initialNote, saveAction: saveCodeResubmissionNoteDraftAction })

    const submitMutation = useMutation({
        mutationFn: (args: { mainFileName: string }) =>
            resubmitStudyCodeAction({
                studyId,
                mainFileName: args.mainFileName,
                resubmissionNote: readNote(),
                originTabId: tabId,
            }),
        // The round keeps its job id, so cached previews of its replaced files have to go.
        invalidates: (_, data) => (data ? [queryKeys.job(data.studyJobId)] : []),
        onSuccess: ({ ideChangesMayBeMissing }) => {
            markNoteSubmitted()
            showToast({ category: 'success', title: CODE_SUBMIT_SUCCESS_TITLE, message: '' })
            if (ideChangesMayBeMissing) showIdeChangesMissing()
            router.push(Routes.studyView({ orgSlug, studyId }))
        },
        onError: (error: unknown) =>
            reportSubmissionFailure(error, [saveDraft()], {
                title: CODE_SUBMIT_FAILURE_TITLE,
                buttonId: RESUBMIT_CODE_BUTTON_ID,
            }),
    })

    const { submit: submitOnce, isSubmitting } = useSubmitOnce(submitMutation)

    const resubmit = useCallback(
        (args: { mainFileName: string }) => {
            if (!canSubmitNote()) return false
            if (noteForm.validate().hasErrors) return false
            submitOnce(args)
            return true
        },
        [canSubmitNote, noteForm, submitOnce],
    )

    const value = useMemo<EditCodeResubmitContextValue>(
        () => ({
            studyId,
            orgName,
            noteForm,
            saveDraft,
            isSaving,
            lastSavedAt,
            resubmit,
            isSubmitting,
            isAwaitingSavedNote,
            publishNoteProvider,
            presence,
            websocketProvider,
        }),
        [
            studyId,
            orgName,
            noteForm,
            saveDraft,
            isSaving,
            lastSavedAt,
            resubmit,
            isSubmitting,
            isAwaitingSavedNote,
            publishNoteProvider,
            presence,
            websocketProvider,
        ],
    )

    return <EditCodeResubmitContext.Provider value={value}>{children}</EditCodeResubmitContext.Provider>
}
