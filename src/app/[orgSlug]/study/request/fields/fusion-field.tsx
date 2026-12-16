'use client'

import { FC, useState } from 'react'
import { Checkbox, MultiSelect, Stack } from '@mantine/core'
import { UseFormReturnType } from '@mantine/form'
import { useQuery } from '@/common'
import { useStudyRequest } from '@/contexts/study-request'
import { FormField, nativeFieldProps } from '@/components/form-field'
import { ReadOnlyField } from '@/components/read-only-field'
import { queryKeys } from '@/lib/query-keys'
import { StudyProposalFormValues } from '@/schema/study-request'
import { getFusionEnabledEnclaveOrgsAction } from '@/server/actions/org.actions'
import { FUSION_SOURCES_ID } from './field-ids'

const CHECKBOX_LABEL = 'Fusion study'
const CHECKBOX_DESCRIPTION = 'Combine data from more than one Data Partner. Each Data Partner reviews the study.'
const SOURCES_LABEL = 'Additional Data Partners'
const SOURCES_DESCRIPTION = 'Your code at each of these Data Partners answers queries from the Data Partner above.'

const NOT_ENABLED = { isLabEnabled: false, orgs: [] }

// What the submitting lab may combine. A lab that is not enabled for fusion gets an empty answer.
export function useFusionOrgs() {
    const { submittingOrgSlug: labSlug } = useStudyRequest()
    const { data = NOT_ENABLED } = useQuery({
        queryKey: queryKeys.fusionOrgs(labSlug),
        queryFn: () => getFusionEnabledEnclaveOrgsAction({ labSlug }),
        enabled: !!labSlug,
    })
    return data
}

interface FusionFieldProps {
    form: UseFormReturnType<StudyProposalFormValues>
    isLocked: boolean
    /** Names of the other Data Partners of a persisted fusion study. Empty for an ordinary study. */
    lockedSourceNames: string[]
}

const LockedSources: FC<{ names: string[] }> = ({ names }) => {
    if (names.length === 0) return null

    return <ReadOnlyField label={SOURCES_LABEL} value={names.join(', ')} />
}

function useFusionFieldState(form: UseFormReturnType<StudyProposalFormValues>) {
    const { isLabEnabled, orgs } = useFusionOrgs()

    // Mirrored because the form is uncontrolled: reading form.values during render would be stale.
    const [isFusion, setIsFusion] = useState(form.getValues().isFusion)
    form.watch('isFusion', ({ value }) => setIsFusion(value))
    const [destinationSlug, setDestinationSlug] = useState(form.getValues().orgSlug)
    form.watch('orgSlug', ({ value }) => setDestinationSlug(value))

    const onToggle = (checked: boolean) => {
        form.setFieldValue('isFusion', checked)
        // An unchecked study must not carry sources into the save.
        if (!checked) form.setFieldValue('fusionSourceOrgSlugs', [])
    }

    const options = orgs
        .filter((org) => org.slug !== destinationSlug)
        .map((org) => ({ value: org.slug, label: org.name }))

    return { isLabEnabled, isFusion, onToggle, options }
}

const SourcesSelect: FC<{
    form: UseFormReturnType<StudyProposalFormValues>
    options: { value: string; label: string }[]
    isVisible: boolean
}> = ({ form, options, isVisible }) => {
    if (!isVisible) return null

    const error = form.errors.fusionSourceOrgSlugs

    return (
        <FormField
            inputId={FUSION_SOURCES_ID}
            label={SOURCES_LABEL}
            required
            description={SOURCES_DESCRIPTION}
            error={error}
            validatesOnBlur
        >
            <MultiSelect
                id={FUSION_SOURCES_ID}
                data-testid="fusion-sources-select"
                w="50%"
                key={form.key('fusionSourceOrgSlugs')}
                data={options}
                searchable
                nothingFoundMessage="Nothing found"
                {...form.getInputProps('fusionSourceOrgSlugs')}
                {...nativeFieldProps(error, { required: true, description: SOURCES_DESCRIPTION })}
            />
        </FormField>
    )
}

export const FusionField: FC<FusionFieldProps> = ({ form, isLocked, lockedSourceNames }) => {
    const { isLabEnabled, isFusion, onToggle, options } = useFusionFieldState(form)

    if (isLocked) return <LockedSources names={lockedSourceNames} />
    if (!isLabEnabled) return null

    return (
        <Stack gap="lg">
            <Checkbox
                label={CHECKBOX_LABEL}
                description={CHECKBOX_DESCRIPTION}
                checked={isFusion}
                onChange={(event) => onToggle(event.currentTarget.checked)}
            />
            <SourcesSelect form={form} options={options} isVisible={isFusion} />
        </Stack>
    )
}
