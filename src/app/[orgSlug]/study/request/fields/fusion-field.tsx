'use client'

import { FC } from 'react'
import { Checkbox, MultiSelect, Stack } from '@mantine/core'
import { UseFormReturnType } from '@mantine/form'
import { FormField, nativeFieldProps } from '@/components/form-field'
import { ReadOnlyField } from '@/components/read-only-field'
import { StudyProposalFormValues } from '@/schema/study-request'
import { FUSION_SOURCES_ID } from './field-ids'
import { useDataPartners } from './use-data-partners'

const CHECKBOX_LABEL = 'Fusion study'
const CHECKBOX_DESCRIPTION = 'Combine data from two or more Data Partners. Each Data Partner reviews the study.'
// "Data Partners" with both words capitalized is an intentional product exception, not a typo.
const PARTNERS_LABEL = 'Data Partners'
const PARTNERS_DESCRIPTION = 'Select every Data Partner whose data the study combines.'

type Form = UseFormReturnType<StudyProposalFormValues>

interface FusionFieldProps {
    form: Form
    isLocked: boolean
    /** Names of every Data Partner of a persisted fusion study. Empty for an ordinary study. */
    lockedPartnerNames: string[]
}

const LockedPartners: FC<{ names: string[] }> = ({ names }) => {
    if (names.length === 0) return null

    return <ReadOnlyField label={PARTNERS_LABEL} value={names.join(', ')} />
}

const PartnersSelect: FC<{ form: Form; isVisible: boolean }> = ({ form, isVisible }) => {
    const { fusionOptions, partnerSlugs, setPartners } = useDataPartners(form)
    if (!isVisible) return null

    const error = form.errors.fusionSourceOrgSlugs

    return (
        <FormField
            inputId={FUSION_SOURCES_ID}
            label={PARTNERS_LABEL}
            required
            description={PARTNERS_DESCRIPTION}
            error={error}
            validatesOnBlur
        >
            <MultiSelect
                id={FUSION_SOURCES_ID}
                data-testid="fusion-partners-select"
                w="50%"
                data={fusionOptions}
                value={partnerSlugs}
                onChange={setPartners}
                searchable
                nothingFoundMessage="Nothing found"
                {...nativeFieldProps(error, { required: true, description: PARTNERS_DESCRIPTION })}
            />
        </FormField>
    )
}

export const FusionField: FC<FusionFieldProps> = ({ form, isLocked, lockedPartnerNames }) => {
    const { isLabEnabled, isFusion, setFusion } = useDataPartners(form)

    if (isLocked) return <LockedPartners names={lockedPartnerNames} />
    if (!isLabEnabled) return null

    return (
        <Stack gap="lg">
            <Checkbox
                label={CHECKBOX_LABEL}
                description={CHECKBOX_DESCRIPTION}
                checked={isFusion}
                onChange={(event) => setFusion(event.currentTarget.checked)}
            />
            <PartnersSelect form={form} isVisible={isFusion} />
        </Stack>
    )
}
