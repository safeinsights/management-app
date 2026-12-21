'use client'

import { liveLimitError } from '@/lib/field-limits'
import { useCallback, useState, type ChangeEvent } from 'react'
import { useDisclosure } from '@mantine/hooks'
import { UseFormReturnType } from '@mantine/form'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { isTitleOverLimit, STUDY_TITLE_OVER_LIMIT_ERROR, type StudyProposalFormValues } from '@/schema/study-request'
import {
    FIELD_ID_TO_FORM_PATH,
    FUSION_SOURCES_ID,
    LANGUAGE_FIELD_ID,
    ORG_SELECT_ID,
    TITLE_INPUT_ID,
} from './fields/field-ids'
import { isAnalysisChoiceShown } from './fields/use-data-partners'

export interface SetupFormLocks {
    isTitleLocked: boolean
    isOrgLocked: boolean
    isLanguageLocked: boolean
}

interface UseSetupFormArgs extends SetupFormLocks {
    form: UseFormReturnType<StudyProposalFormValues>
    /**
     * The persisted title. The context fills the form from the draft in an effect, so without this
     * the first paint reads an empty box and heads the page "Untitled study" (OTTER-619).
     */
    initialTitle?: string
    /**
     * True only on the first visit. The modal's warning is that the Data Partner and the language
     * cannot be changed after this step, so by the time the researcher navigates back to a persisted
     * draft there is nothing left to warn about and a valid click proceeds straight away (OTTER-764).
     */
    requiresConfirmation: boolean
    /** Runs on a valid click when no confirmation is required. */
    onProceed: () => void
}

export function useSetupForm({
    form,
    initialTitle,
    isTitleLocked,
    isOrgLocked,
    isLanguageLocked,
    requiresConfirmation,
    onProceed,
}: UseSetupFormArgs) {
    // The form is uncontrolled, so reading form.values during render would freeze the counter.
    const [titleValue, setTitleValue] = useState(form.getValues().title || initialTitle || '')
    form.watch('title', ({ value }) => setTitleValue(value ?? ''))

    const [isConfirmOpen, { open: openConfirm, close: closeConfirm }] = useDisclosure(false)

    const titleError = liveLimitError(isTitleOverLimit(titleValue), STUDY_TITLE_OVER_LIMIT_ERROR, form.errors.title)

    const onTitleChange = useCallback(
        (event: ChangeEvent<HTMLInputElement>) => form.setFieldValue('title', event.currentTarget.value),
        [form],
    )

    // Figma holds a blank title's error for the click (OTTER-964); over-limit is already live.
    const onTitleBlur = useCallback(() => {
        if (!form.getValues().title?.trim()) return
        form.validateField('title')
    }, [form])

    // Rebuilt per click: the language field is absent until a partner is chosen and a locked
    // field has nothing focusable, so a stale id would leave the click looking dead.
    const visibleFieldIds = useCallback(() => {
        const ids: string[] = []
        if (!isTitleLocked) ids.push(TITLE_INPUT_ID)
        const values = form.getValues()
        // A fusion study lists its Data Partners first, and asks which one runs the analysis only
        // once there is a choice.
        if (!isOrgLocked && values.isFusion) ids.push(FUSION_SOURCES_ID)
        if (!isOrgLocked && (!values.isFusion || isAnalysisChoiceShown(values))) ids.push(ORG_SELECT_ID)
        if (!isLanguageLocked && form.getValues().orgSlug) ids.push(LANGUAGE_FIELD_ID)
        return ids
    }, [form, isTitleLocked, isOrgLocked, isLanguageLocked])

    // Gated on "did a field the user can act on fail", not schema-wide hasErrors: a locked field
    // has no error slot, so gating on it is the OTTER-647 dead button.
    const attemptContinue = useCallback(() => {
        const { errors } = form.validate()

        const invalidFieldId = focusFirstInvalid(visibleFieldIds(), (fieldId) => {
            const path = FIELD_ID_TO_FORM_PATH[fieldId as keyof typeof FIELD_ID_TO_FORM_PATH]
            return !!errors[path]
        })

        if (invalidFieldId) return

        if (requiresConfirmation) {
            openConfirm()
            return
        }

        onProceed()
    }, [form, visibleFieldIds, openConfirm, requiresConfirmation, onProceed])

    return {
        titleValue,
        titleError,
        onTitleChange,
        onTitleBlur,
        attemptContinue,
        isConfirmOpen,
        closeConfirm,
    }
}
