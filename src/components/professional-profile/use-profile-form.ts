'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { useForm, useMutation, zodResolver } from '@/common'
import { showToast } from '@/components/toast-notifications'
import { extractActionFailure } from '@/lib/errors'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { queryKeys } from '@/lib/query-keys'
import {
    MAX_RESEARCH_WORK,
    PROFILE_REQUIRED_ERRORS,
    profileSchema,
    type ProfileValues,
} from '@/schema/researcher-profile'
import { saveResearcherProfileAction } from '@/server/actions/researcher-profile.actions'
import type { ProfessionalProfileData } from './use-professional-profile'
import { profileFieldId, useProfileList } from './use-profile-list'

const EMPTY_AFFILIATION = { affiliation: '', position: '', profileUrl: '' }
const EMPTY_RESEARCH_WORK = { description: '', url: '' }

// Each list keeps one entry, blank if need be, for its fields to edit.
const atLeastOne = <Entry>(entries: Entry[], empty: Entry) => (entries.length > 0 ? entries : [{ ...empty }])

export const toAffiliationEntries = ({ affiliations }: ProfessionalProfileData) =>
    affiliations.map(({ affiliation, position, profileUrl }) => ({
        affiliation,
        position,
        profileUrl: profileUrl ?? '',
    }))

export const toResearchWorkEntries = ({ researchWork }: ProfessionalProfileData) =>
    researchWork.map(({ description, url }) => ({ description, url }))

const toProfileValues = (data: ProfessionalProfileData): ProfileValues => {
    const { profile, primaryEmail, verifiedEmails } = data
    return {
        // Empty until the first save, so the researcher chooses the address Data Partners see. Always
        // empty without a choice: the save then takes the one verified address itself.
        email: verifiedEmails.length > 1 && profile?.savedAt ? (primaryEmail ?? '') : '',
        affiliations: atLeastOne(toAffiliationEntries(data), EMPTY_AFFILIATION),
        degree: profile?.educationDegree ?? '',
        isCurrentlyPursuing: profile?.educationIsCurrentlyPursuing ?? false,
        expectedCompletionYear: profile?.educationExpectedCompletionYear ?? null,
        educationInstitution: profile?.educationInstitution ?? '',
        fieldOfStudy: profile?.educationFieldOfStudy ?? '',
        professionalBackgroundUrl: profile?.professionalBackgroundUrl ?? '',
        researchWork: atLeastOne(toResearchWorkEntries(data), EMPTY_RESEARCH_WORK),
        additionalDetails: profile?.additionalDetails ? JSON.stringify(profile.additionalDetails) : '',
    }
}

// Page order, which is the "first" that focus goes to after a failed save.
const orderedProfilePaths = ({ affiliations, researchWork }: ProfileValues) => [
    'email',
    ...affiliations.flatMap((_, index) =>
        ['affiliation', 'position', 'profileUrl'].map((field) => `affiliations.${index}.${field}`),
    ),
    'degree',
    'expectedCompletionYear',
    'educationInstitution',
    'fieldOfStudy',
    'professionalBackgroundUrl',
    ...researchWork.flatMap((_, index) => ['description', 'url'].map((field) => `researchWork.${index}.${field}`)),
    'additionalDetails',
]

const focusFirstProfileError = (values: ProfileValues, errors: Record<string, unknown>) => {
    // A closed row's fields are not in the page, so focus goes to the first error that is.
    const fieldIds = orderedProfilePaths(values)
        .map(profileFieldId)
        .filter((fieldId) => document.getElementById(fieldId))
    focusFirstInvalid(fieldIds, (fieldId) => Boolean(errors[fieldId.slice(profileFieldId('').length)]))
}

const validateProfile = (values: ProfileValues, hasEmailChoice: boolean) => ({
    ...zodResolver(profileSchema)(values),
    ...(hasEmailChoice && !values.email ? { email: PROFILE_REQUIRED_ERRORS.email } : {}),
})

const REQUIRED_ERRORS = new Set<unknown>(Object.values(PROFILE_REQUIRED_ERRORS))
const LIST_PATH = /^(affiliations|researchWork)\./

// In the two lists, blur, Add and Update report only a bad URL or length; what is missing waits for Save.
const validateBeforeSave = (values: ProfileValues, hasEmailChoice: boolean) =>
    Object.fromEntries(
        Object.entries(validateProfile(values, hasEmailChoice)).filter(
            ([path, error]) => !(LIST_PATH.test(path) && REQUIRED_ERRORS.has(error)),
        ),
    )

export function useProfileForm(data: ProfessionalProfileData) {
    const hasSaved = Boolean(data.profile?.savedAt)
    const hasEmailChoice = data.verifiedEmails.length > 1
    const [isEditing, setEditing] = useState(!hasSaved)
    const [focusErrors, setFocusErrors] = useState<Record<string, unknown> | null>(null)

    const form = useForm<ProfileValues>({
        initialValues: toProfileValues(data),
        validate: (values) => validateBeforeSave(values, hasEmailChoice),
    })
    const affiliations = useProfileList(form, 'affiliations', { empty: EMPTY_AFFILIATION })
    const researchWork = useProfileList(form, 'researchWork', { empty: EMPTY_RESEARCH_WORK, max: MAX_RESEARCH_WORK })
    const lists = [affiliations, researchWork]

    // After the render, so a row that Save opened has its fields in the page to focus.
    useEffect(() => {
        if (focusErrors) focusFirstProfileError(form.getValues(), focusErrors)
        // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per failed save, not per form change
    }, [focusErrors])

    const showErrors = (errors: Record<string, unknown>) => {
        form.setErrors(errors as Record<string, string>)
        lists.forEach((list) => list.reveal(errors))
        setFocusErrors(errors)
    }

    const save = useMutation({
        mutationFn: saveResearcherProfileAction,
        invalidates: () => [queryKeys.professionalProfile()],
        onSuccess: () => {
            setEditing(false)
            showToast({ category: 'success', title: 'Profile saved' })
        },
        onError: (error) => {
            const failure = extractActionFailure(error)
            // Without the select there is nowhere to show an email error, so it falls to the toast.
            if (hasEmailChoice && failure && typeof failure !== 'string' && failure.email) {
                showErrors({ email: failure.email })
                return
            }
            showToast({ category: 'error', title: 'Profile could not be saved. Try again.' })
        },
    })

    const submit = (event: FormEvent) => {
        event.preventDefault()
        if (save.isPending) return
        lists.forEach((list) => list.dropBlankDraft())
        const values = form.getValues()
        const errors = validateProfile(values, hasEmailChoice)
        if (Object.keys(errors).length > 0) showErrors(errors)
        else save.mutate(values)
    }

    // The form restarts from the saved profile on every edit, so Cancel has nothing to undo.
    const edit = () => {
        const values = toProfileValues(data)
        form.setInitialValues(values)
        form.setValues(values)
        form.clearErrors()
        lists.forEach((list) => list.reset(values))
        setEditing(true)
    }

    return {
        form,
        submit,
        cancel: () => setEditing(false),
        edit,
        affiliations,
        researchWork,
        isEditing,
        isSaving: save.isPending,
        hasSaved,
        hasEmailChoice,
        fullName: [data.user.firstName, data.user.lastName].filter(Boolean).join(' '),
        displayEmail: data.primaryEmail || data.verifiedEmails[0] || '',
        savedAt: data.profile?.savedAt ?? null,
    }
}

export type ProfileForm = ReturnType<typeof useProfileForm>
