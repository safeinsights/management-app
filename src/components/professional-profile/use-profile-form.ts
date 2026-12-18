'use client'

import { useState } from 'react'
import { useForm, useMutation, zodResolver } from '@/common'
import { showToast } from '@/components/toast-notifications'
import { extractActionFailure } from '@/lib/errors'
import { focusFirstInvalid } from '@/lib/focus-first-invalid'
import { queryKeys } from '@/lib/query-keys'
import { PROFILE_REQUIRED_ERRORS, profileSchema, type ProfileValues } from '@/schema/researcher-profile'
import { saveResearcherProfileAction } from '@/server/actions/researcher-profile.actions'
import type { ProfessionalProfileData } from './use-professional-profile'

export const profileFieldId = (path: string) => `profile-${path}`

const toProfileValues = ({
    profile,
    primaryEmail,
    verifiedEmails,
    affiliations,
    researchWork,
}: ProfessionalProfileData): ProfileValues => ({
    // Empty until the first save, so the researcher chooses the address Data Partners see. Always
    // empty without a choice: the save then takes the one verified address itself.
    email: verifiedEmails.length > 1 && profile?.savedAt ? (primaryEmail ?? '') : '',
    affiliations: affiliations.map(({ affiliation, position, profileUrl }) => ({
        affiliation,
        position,
        profileUrl: profileUrl ?? '',
    })),
    degree: profile?.educationDegree ?? '',
    isCurrentlyPursuing: profile?.educationIsCurrentlyPursuing ?? false,
    expectedCompletionYear: profile?.educationExpectedCompletionYear ?? null,
    educationInstitution: profile?.educationInstitution ?? '',
    fieldOfStudy: profile?.educationFieldOfStudy ?? '',
    professionalBackgroundUrl: profile?.professionalBackgroundUrl ?? '',
    researchWork: researchWork.map(({ description, url }) => ({ description, url })),
    additionalDetails: profile?.additionalDetails ? JSON.stringify(profile.additionalDetails) : '',
})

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
    const fieldIds = orderedProfilePaths(values).map(profileFieldId)
    focusFirstInvalid(fieldIds, (fieldId) => Boolean(errors[fieldId.slice(profileFieldId('').length)]))
}

const validateProfile = (values: ProfileValues, hasEmailChoice: boolean) => ({
    ...zodResolver(profileSchema)(values),
    ...(hasEmailChoice && !values.email ? { email: PROFILE_REQUIRED_ERRORS.email } : {}),
})

export function useProfileForm(data: ProfessionalProfileData) {
    const hasSaved = Boolean(data.profile?.savedAt)
    const hasEmailChoice = data.verifiedEmails.length > 1
    const [isEditing, setEditing] = useState(!hasSaved)

    const form = useForm<ProfileValues>({
        initialValues: toProfileValues(data),
        validate: (values) => validateProfile(values, hasEmailChoice),
    })

    const save = useMutation({
        mutationFn: saveResearcherProfileAction,
        invalidates: () => [queryKeys.professionalProfile()],
        onSuccess: (_result, values) => {
            form.setInitialValues(values)
            form.resetDirty(values)
            setEditing(false)
            showToast({ category: 'success', title: 'Profile saved' })
        },
        onError: (error) => {
            const failure = extractActionFailure(error)
            // Without the select there is nowhere to show an email error, so it falls to the toast.
            if (hasEmailChoice && failure && typeof failure !== 'string' && failure.email) {
                form.setFieldError('email', failure.email)
                focusFirstProfileError(form.getValues(), failure)
                return
            }
            showToast({ category: 'error', title: 'Profile could not be saved. Try again.' })
        },
    })

    const submit = form.onSubmit(
        (values) => {
            if (!save.isPending) save.mutate(values)
        },
        (errors) => focusFirstProfileError(form.getValues(), errors),
    )

    const cancel = () => {
        form.reset()
        setEditing(false)
    }

    return {
        form,
        submit,
        cancel,
        edit: () => setEditing(true),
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
