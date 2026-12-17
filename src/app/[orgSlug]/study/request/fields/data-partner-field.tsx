'use client'

import { FC, useState } from 'react'
import { useUser } from '@clerk/nextjs'
import { Select } from '@mantine/core'
import { UseFormReturnType } from '@mantine/form'
import { useQuery } from '@/common'
import { FormField, nativeFieldProps } from '@/components/form-field'
import { ReadOnlyField } from '@/components/read-only-field'
import { getStudyCapableEnclaveOrgsAction } from '@/server/actions/org.actions'
import { StudyProposalFormValues } from '@/schema/study-request'
import { ORG_SELECT_ID } from './field-ids'
import { useFusionOrgs } from './fusion-field'
import { queryKeys } from '@/lib/query-keys'

// "Data Partner" with both words capitalized is an intentional product exception, not a typo.
const LABEL = 'Data Partner'
const DESCRIPTION = 'Select a Data Partner to see the programming languages they support.'

interface DataPartnerFieldProps {
    form: UseFormReturnType<StudyProposalFormValues>
    isLocked: boolean
    lockedOrgName?: string
}

function useStudyCapableOrgs(form: UseFormReturnType<StudyProposalFormValues>) {
    const { user, isLoaded } = useUser()
    const fusion = useFusionOrgs()
    const [isFusion, setIsFusion] = useState(form.getValues().isFusion)
    form.watch('isFusion', ({ value }) => setIsFusion(value))
    const isSessionReady = isLoaded && !!user

    const { data: orgs = [], isLoading } = useQuery({
        queryKey: queryKeys.orgsWithLanguages(),
        queryFn: () => getStudyCapableEnclaveOrgsAction(),
        // The action's ability check needs a resolved Clerk session.
        enabled: isSessionReady,
    })

    // A fusion study can only be filed under a Data Partner that is enabled for fusion.
    const fusionSlugs = new Set(fusion.orgs.map((org) => org.slug))
    const options = orgs
        .filter((o) => !isFusion || fusionSlugs.has(o.slug))
        .map((o) => ({ value: o.slug, label: o.name }))

    return { options, isLoading, isSessionReady }
}

export const DataPartnerField: FC<DataPartnerFieldProps> = ({ form, isLocked, lockedOrgName }) => {
    const { options, isLoading, isSessionReady } = useStudyCapableOrgs(form)

    if (isLocked) return <ReadOnlyField label={LABEL} value={lockedOrgName || form.getValues().orgSlug} />

    const error = form.errors.orgSlug

    return (
        <FormField
            inputId={ORG_SELECT_ID}
            label={LABEL}
            required
            description={DESCRIPTION}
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
                // A query held back by `enabled` reports isLoading false, so the Select would
                // otherwise open with an empty list.
                disabled={isLoading || !isSessionReady}
                searchable
                nothingFoundMessage="Nothing found"
                {...form.getInputProps('orgSlug')}
                {...nativeFieldProps(error, { required: true, description: DESCRIPTION })}
            />
        </FormField>
    )
}
