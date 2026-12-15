'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { type HocuspocusProvider } from '@hocuspocus/provider'
import { useForm, useMutation, zodResolver } from '@/common'
import { reportMutationError } from '@/components/errors'
import { type ActionResponse } from '@/lib/errors'
import { useProviderSynced } from '@/lib/realtime/use-provider-synced'
import { useSingleUserEditing } from '@/lib/realtime/yjs-websocket-context'
import {
    initialResubmitNoteValue,
    resubmissionNoteToLexicalJson,
    resubmitNoteSchema,
    type ResubmitNoteValue,
} from '@/schema/resubmission-note'

const AUTOSAVE_DEBOUNCE_MS = 800

interface UseResubmissionNoteDraftOptions {
    studyId: string
    initialNote: string
    saveAction: (args: { studyId: string; note: string }) => Promise<ActionResponse<unknown>>
}

// The resubmission note of Edit proposal and Edit code: its form, its draft column, and whether it
// holds the shared draft yet.
export function useResubmissionNoteDraft({ studyId, initialNote, saveAction }: UseResubmissionNoteDraftOptions) {
    const singleUserEditing = useSingleUserEditing()
    const [noteProvider, setNoteProvider] = useState<HocuspocusProvider | null>(null)
    const isNoteSynced = useProviderSynced(noteProvider)

    // Legacy plain-text drafts are normalized up front so dirty-tracking and submit see one shape.
    const normalizedInitialNote = resubmissionNoteToLexicalJson(initialNote)

    const noteForm = useForm<ResubmitNoteValue>({
        validate: zodResolver(resubmitNoteSchema),
        initialValues: { ...initialResubmitNoteValue, resubmissionNote: normalizedInitialNote },
    })

    // Refs track a single in-flight save so a flurry of keystrokes collapses into one call
    // (OTTER-521, OTTER-558).
    const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null)
    const lastSavedNoteRef = useRef<string>(normalizedInitialNote)
    const pendingNoteRef = useRef<string>(normalizedInitialNote)
    const savingNoteRef = useRef<string | null>(null)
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
        mutationFn: (note: string) => saveAction({ studyId, note }),
        onError: (error: unknown) => {
            if (!isMountedRef.current) return
            reportSaveError(error)
        },
    })

    const flushSave = useCallback(
        async (note: string): Promise<boolean> => {
            if (note === lastSavedNoteRef.current) return true

            if (savingNoteRef.current === note && inFlightSaveRef.current) return inFlightSaveRef.current

            if (inFlightSaveRef.current) {
                await inFlightSaveRef.current
                if (note === lastSavedNoteRef.current) return true
            }

            savingNoteRef.current = note
            const savePromise = saveMutation
                .mutateAsync(note)
                .then(() => {
                    lastSavedNoteRef.current = note
                    setLastSavedAt(new Date())
                    return true
                })
                .catch(() => false)
                .finally(() => {
                    if (savingNoteRef.current === note) {
                        savingNoteRef.current = null
                        inFlightSaveRef.current = null
                    }
                })
            inFlightSaveRef.current = savePromise

            return savePromise
        },
        [saveMutation],
    )

    const currentNote = noteForm.values.resubmissionNote

    // In collaborative mode the Yjs doc is the live persistence; in single-user mode this debounce
    // is the only persistence.
    useEffect(() => {
        pendingNoteRef.current = currentNote
        if (!singleUserEditing) return
        if (currentNote === lastSavedNoteRef.current) return
        const handle = setTimeout(() => {
            void flushSave(currentNote)
        }, AUTOSAVE_DEBOUNCE_MS)
        return () => clearTimeout(handle)
    }, [currentNote, singleUserEditing, flushSave])

    // Saves a note typed inside the last debounce window. Returns false on failure, so a failed
    // resubmit's toast does not promise the work is saved.
    const saveDraft = useCallback(() => flushSave(pendingNoteRef.current), [flushSave])

    const readNote = useCallback(() => pendingNoteRef.current, [])

    // The submitted note needs no draft any more, so a debounce still pending must not save it.
    const markNoteSubmitted = useCallback(() => {
        lastSavedNoteRef.current = pendingNoteRef.current
    }, [])

    // Reads the provider live: the connection can drop while the confirmation is open.
    const canSubmitNote = useCallback(
        () => singleUserEditing || (noteProvider?.isSynced ?? false),
        [singleUserEditing, noteProvider],
    )

    return {
        noteForm,
        saveDraft,
        isSaving: saveMutation.isPending,
        lastSavedAt,
        readNote,
        markNoteSubmitted,
        /** True until the note holds the shared draft; a submit before that would send a stale note. */
        isAwaitingSavedNote: !singleUserEditing && !isNoteSynced,
        canSubmitNote,
        publishNoteProvider: setNoteProvider,
    }
}
