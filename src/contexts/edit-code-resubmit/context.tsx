'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { type UseFormReturnType } from '@mantine/form'
import { type HocuspocusProvider, type HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { showToast } from '@/components/toast-notifications'
import { useForm, useMutation, zodResolver } from '@/common'
import { reportMutationError } from '@/components/errors'
import {
    CODE_SUBMIT_FAILURE_TITLE,
    CODE_SUBMIT_SUCCESS_TITLE,
    reportSubmissionFailure,
} from '@/contexts/proposal/hooks/submission-toasts'
import { queryKeys } from '@/lib/query-keys'
import { Routes } from '@/lib/routes'
import {
    initialResubmitNoteValue,
    RESUBMIT_CODE_BUTTON_ID,
    resubmissionNoteToLexicalJson,
    resubmitNoteSchema,
    type ResubmitNoteValue,
} from '@/schema/resubmission-note'
import { resubmitStudyCodeAction, saveCodeResubmissionNoteDraftAction } from '@/server/actions/study-code.actions'
import { useCodeSubmissionPresence, type CodeSubmissionPresence } from '@/hooks/use-code-submission-presence'
import { useStudyEvents } from '@/hooks/use-study-events'
import { useSingleUserEditing, useYjsWebsocket } from '@/lib/realtime/yjs-websocket-context'
import { useProviderSynced } from '@/lib/realtime/use-provider-synced'
import { useSubmitOnce } from '@/hooks/use-submit-once'

interface EditCodeResubmitContextValue {
    studyId: string
    orgName: string
    noteForm: UseFormReturnType<ResubmitNoteValue>
    saveDraft: () => Promise<boolean>
    isSaving: boolean
    lastSavedAt: Date | null
    /** False when the submit did not start: the note is invalid or not synced with the shared draft. */
    resubmit: (args: { mainFileName: string; fileNames: string[] }) => boolean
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

const AUTOSAVE_DEBOUNCE_MS = 800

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
    const singleUserEditing = useSingleUserEditing()
    const [noteProvider, setNoteProvider] = useState<HocuspocusProvider | null>(null)
    const isNoteSynced = useProviderSynced(noteProvider)
    const isAwaitingSavedNote = !singleUserEditing && !isNoteSynced

    // Legacy plain-text drafts are normalized up front so dirty-tracking and submit see one shape.
    const normalizedInitialNote = resubmissionNoteToLexicalJson(initialNote)

    const noteForm = useForm<ResubmitNoteValue>({
        validate: zodResolver(resubmitNoteSchema),
        initialValues: { ...initialResubmitNoteValue, resubmissionNote: normalizedInitialNote },
    })

    const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null)
    const lastSavedValueRef = useRef<string>(normalizedInitialNote)
    const pendingValueRef = useRef<string>(normalizedInitialNote)
    const savingValueRef = useRef<string | null>(null)
    const inFlightSaveRef = useRef<Promise<boolean> | null>(null)

    // A Server Action posts to whatever route is current, so an autosave in flight across a
    // navigation rejects; reporting it would toast on a page the researcher already left.
    const isMountedRef = useRef(true)
    useEffect(() => {
        isMountedRef.current = true
        return () => {
            isMountedRef.current = false
        }
    }, [])

    const reportSaveError = reportMutationError('Unable to save resubmission note draft')
    const saveMutation = useMutation({
        mutationFn: (note: string) => saveCodeResubmissionNoteDraftAction({ studyId, note }),
        onError: (error: unknown) => {
            if (!isMountedRef.current) return
            reportSaveError(error)
        },
    })

    const flushSave = useCallback(
        async (value: string) => {
            if (value === lastSavedValueRef.current) return true

            if (savingValueRef.current === value && inFlightSaveRef.current) return inFlightSaveRef.current

            if (inFlightSaveRef.current) {
                await inFlightSaveRef.current
                if (value === lastSavedValueRef.current) return true
            }

            savingValueRef.current = value
            const savePromise = saveMutation
                .mutateAsync(value)
                .then(() => {
                    lastSavedValueRef.current = value
                    setLastSavedAt(new Date())
                    return true
                })
                .catch(() => false)
                .finally(() => {
                    if (savingValueRef.current === value) {
                        savingValueRef.current = null
                        inFlightSaveRef.current = null
                    }
                })
            inFlightSaveRef.current = savePromise

            try {
                return await savePromise
            } catch {
                return false
            }
        },
        [saveMutation],
    )

    const currentNote = noteForm.values.resubmissionNote

    // In collaborative mode the Yjs doc is the live persistence; in single-user mode this debounce
    // is the only persistence.
    useEffect(() => {
        pendingValueRef.current = currentNote
        if (!singleUserEditing) return
        if (currentNote === lastSavedValueRef.current) return
        const handle = setTimeout(() => {
            void flushSave(currentNote)
        }, AUTOSAVE_DEBOUNCE_MS)
        return () => clearTimeout(handle)
    }, [currentNote, singleUserEditing, flushSave])

    const saveDraft = useCallback(async () => {
        return flushSave(pendingValueRef.current)
    }, [flushSave])

    const submitMutation = useMutation({
        mutationFn: (args: { mainFileName: string; fileNames: string[] }) =>
            resubmitStudyCodeAction({
                studyId,
                mainFileName: args.mainFileName,
                fileNames: args.fileNames,
                resubmissionNote: pendingValueRef.current,
                originTabId: tabId,
            }),
        // The round keeps its job id, so cached previews of its replaced files have to go.
        invalidates: (_, data) => (data ? [queryKeys.job(data.studyJobId)] : []),
        onSuccess: () => {
            lastSavedValueRef.current = pendingValueRef.current
            showToast({ category: 'success', title: CODE_SUBMIT_SUCCESS_TITLE, message: '' })
            router.push(Routes.studyView({ orgSlug, studyId }))
        },
        onError: (error: unknown) =>
            reportSubmissionFailure(error, [flushSave(pendingValueRef.current)], {
                title: CODE_SUBMIT_FAILURE_TITLE,
                buttonId: RESUBMIT_CODE_BUTTON_ID,
            }),
    })

    const { submit: submitOnce, isSubmitting } = useSubmitOnce(submitMutation)

    const resubmit = useCallback(
        (args: { mainFileName: string; fileNames: string[] }) => {
            // Read live: the connection can drop while the confirmation is open.
            if (!singleUserEditing && !noteProvider?.isSynced) return false
            if (noteForm.validate().hasErrors) return false
            submitOnce(args)
            return true
        },
        [singleUserEditing, noteProvider, noteForm, submitOnce],
    )

    const value = useMemo<EditCodeResubmitContextValue>(
        () => ({
            studyId,
            orgName,
            noteForm,
            saveDraft,
            isSaving: saveMutation.isPending,
            lastSavedAt,
            resubmit,
            isSubmitting,
            isAwaitingSavedNote,
            publishNoteProvider: setNoteProvider,
            presence,
            websocketProvider,
        }),
        [
            studyId,
            orgName,
            noteForm,
            saveDraft,
            saveMutation.isPending,
            lastSavedAt,
            resubmit,
            isSubmitting,
            isAwaitingSavedNote,
            presence,
            websocketProvider,
        ],
    )

    return <EditCodeResubmitContext.Provider value={value}>{children}</EditCodeResubmitContext.Provider>
}
