'use client'

import { FC } from 'react'
import { Select } from '@mantine/core'
import { UseFormReturnType } from '@mantine/form'
import { FormField, nativeFieldProps } from '@/components/form-field'
import { ReadOnlyField } from '@/components/read-only-field'
import { StudyProposalFormValues } from '@/schema/study-request'
import { ORG_SELECT_ID } from './field-ids'
import { useDataPartners } from './use-data-partners'

// "Data Partner" with both words capitalized is an intentional product exception, not a typo.
const SINGLE = {
    label: 'Data Partner',
    description: 'Select a Data Partner to see the programming languages they support.',
}
// Every Data Partner of a fusion study is chosen in the list above; this only says where the main code runs.
const ANALYSIS = {
    label: 'Runs the analysis',
    description:
        'Your main code runs at this Data Partner and its outputs are kept there. Your code at the others answers its queries.',
}

interface DataPartnerFieldProps {
    form: UseFormReturnType<StudyProposalFormValues>
    isLocked: boolean
    lockedOrgName?: string
    /** True for a persisted fusion study, whose Data Partners are listed by the fusion field. */
    isLockedFusion?: boolean
}

function useDataPartnerField(form: UseFormReturnType<StudyProposalFormValues>) {
    const partners = useDataPartners(form)
    if (!partners.isFusion) {
        return { text: SINGLE, options: partners.singleOptions, isVisible: true, onPick: undefined, ...partners }
    }

    return {
        text: ANALYSIS,
        options: partners.analysisOptions,
        isVisible: partners.isAnalysisChoiceVisible,
        onPick: (slug: string | null) => partners.setAnalysis(slug ?? ''),
        ...partners,
    }
}

export const DataPartnerField: FC<DataPartnerFieldProps> = ({ form, isLocked, lockedOrgName, isLockedFusion }) => {
    const { text, options, isVisible, isLoading, onPick } = useDataPartnerField(form)
    const inputProps = form.getInputProps('orgSlug')
    const lockedLabel = isLockedFusion ? ANALYSIS.label : SINGLE.label

    if (isLocked) return <ReadOnlyField label={lockedLabel} value={lockedOrgName || form.getValues().orgSlug} />
    if (!isVisible) return null

    const error = form.errors.orgSlug

    return (
        <FormField
            inputId={ORG_SELECT_ID}
            label={text.label}
            required
            description={text.description}
            error={error}
            validatesOnBlur
        >
            <Select
                id={ORG_SELECT_ID}
                data-testid="org-select"
                w="50%"
                key={form.key('orgSlug')}
                allowDeselect={false}
                data={options}
                // Step 1 shows no placeholder text, like Step 2 (OTTER-691).
                placeholder=""
                disabled={isLoading}
                searchable
                nothingFoundMessage="Nothing found"
                {...inputProps}
                onChange={onPick ?? inputProps.onChange}
                {...nativeFieldProps(error, { required: true, description: text.description })}
            />
        </FormField>
    )
}
