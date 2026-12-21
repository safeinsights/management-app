'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { type UseFormReturnType } from '@mantine/form'
import { type HocuspocusProvider, type HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { useForm, zodResolver } from '@/common'
import {
    draftProposalFormSchema,
    initialProposalValues,
    PROPOSAL_PAGE_COLLAB_KEYS,
    type ProposalFormValues,
} from '@/app/[orgSlug]/study/[studyId]/proposal/schema'
import { type useYjsFormMap } from '@/hooks/use-yjs-form-map'
import { useProposalCollaboration } from '@/hooks/use-proposal-collaboration'
import { useResubmissionNoteDraft } from '@/hooks/use-resubmission-note-draft'
import { definedDraftFields } from '@/contexts/proposal'
import { useResubmitProposal } from './hooks/use-resubmit-proposal'
import { type ResubmitNoteValue } from '@/schema/resubmission-note'
import { saveProposalResubmissionNoteDraftAction } from '@/server/actions/proposal-resubmission.actions'

export type EditResubmitDraftData = Partial<ProposalFormValues>

interface EditResubmitContextValue {
    studyId: string
    form: UseFormReturnType<ProposalFormValues>
    noteForm: UseFormReturnType<ResubmitNoteValue>
    flushNote: () => Promise<boolean>
    /** False when the submit did not start: a form is invalid or the note is not synced with the shared draft. */
    resubmit: () => boolean
    isSubmitting: boolean
    isSavingNote: boolean
    noteLastSavedAt: Date | null
    /** True until the note holds the shared draft; a submit before that would send a stale note. */
    isAwaitingSavedNote: boolean
    publishNoteProvider: (provider: HocuspocusProvider | null) => void
    websocketProvider: HocuspocusProviderWebsocket | null
    yjsForm: ReturnType<typeof useYjsFormMap>
}

const EditResubmitContext = createContext<EditResubmitContextValue | null>(null)

export function useEditResubmit(): EditResubmitContextValue {
    const ctx = useContext(EditResubmitContext)
    if (!ctx) throw new Error('useEditResubmit must be used within EditResubmitProvider')
    return ctx
}

interface EditResubmitProviderProps {
    children: ReactNode
    studyId: string
    draftData?: EditResubmitDraftData
    initialNote?: string
}

export function EditResubmitProvider({ children, studyId, draftData, initialNote = '' }: EditResubmitProviderProps) {
    // The same resolver as Step 2: this page no longer renders the title either (OTTER-762), and
    // the card wording for the required fields lives in that schema. No validateInputOnChange: an
    // error must clear while editing and stay gone until the next blur or Resubmit, but
    // re-validating per keystroke would put it straight back (OTTER-691).
    const form = useForm<ProposalFormValues>({
        validate: zodResolver(draftProposalFormSchema),
        initialValues: { ...initialProposalValues, ...definedDraftFields(draftData) },
    })

    const {
        noteForm,
        saveDraft: flushNote,
        isSaving: isSavingNote,
        lastSavedAt: noteLastSavedAt,
        isAwaitingSavedNote,
        canSubmitNote,
        publishNoteProvider,
    } = useResubmissionNoteDraft({ studyId, initialNote, saveAction: saveProposalResubmissionNoteDraftAction })

    const { websocketProvider, yjsForm } = useProposalCollaboration({
        studyId,
        form,
        collabKeys: PROPOSAL_PAGE_COLLAB_KEYS,
    })

    const { resubmit, isSubmitting } = useResubmitProposal({
        studyId,
        form,
        noteForm,
        flushNote,
        canSubmitNote,
    })

    const value = useMemo(
        () => ({
            studyId,
            form,
            noteForm,
            flushNote,
            resubmit,
            isSubmitting,
            isSavingNote,
            noteLastSavedAt,
            isAwaitingSavedNote,
            publishNoteProvider,
            websocketProvider,
            yjsForm,
        }),
        [
            studyId,
            form,
            noteForm,
            flushNote,
            resubmit,
            isSubmitting,
            isSavingNote,
            noteLastSavedAt,
            isAwaitingSavedNote,
            publishNoteProvider,
            websocketProvider,
            yjsForm,
        ],
    )

    return <EditResubmitContext.Provider value={value}>{children}</EditResubmitContext.Provider>
}
