'use client'

import { useState } from 'react'
import { useUser } from '@clerk/nextjs'
import { UseFormReturnType } from '@mantine/form'
import { useQuery } from '@/common'
import { useStudyRequest } from '@/contexts/study-request'
import { queryKeys } from '@/lib/query-keys'
import { StudyProposalFormValues } from '@/schema/study-request'
import { getFusionEnabledEnclaveOrgsAction, getStudyCapableEnclaveOrgsAction } from '@/server/actions/org.actions'

type Form = UseFormReturnType<StudyProposalFormValues>
type Option = { value: string; label: string }

const NOT_ENABLED = { isLabEnabled: false, orgs: [] }

// What the submitting lab may combine. A lab that is not enabled for fusion gets an empty answer.
function useFusionOrgs() {
    const { submittingOrgSlug: labSlug } = useStudyRequest()
    const { data = NOT_ENABLED } = useQuery({
        queryKey: queryKeys.fusionOrgs(labSlug),
        queryFn: () => getFusionEnabledEnclaveOrgsAction({ labSlug }),
        enabled: !!labSlug,
    })
    return data
}

function useStudyCapableOrgs() {
    const { user, isLoaded } = useUser()
    const isSessionReady = isLoaded && !!user
    const { data: orgs = [], isLoading } = useQuery({
        queryKey: queryKeys.orgsWithLanguages(),
        queryFn: () => getStudyCapableEnclaveOrgsAction(),
        // The action's ability check needs a resolved Clerk session.
        enabled: isSessionReady,
    })
    // A query held back by `enabled` reports isLoading false, so the list would otherwise open empty.
    return { orgs, isLoading: isLoading || !isSessionReady }
}

// Mirrored because the form is uncontrolled: reading form.values during render would be stale.
function useWatched<K extends 'isFusion' | 'orgSlug' | 'fusionSourceOrgSlugs'>(form: Form, path: K) {
    const [value, setValue] = useState(form.getValues()[path])
    form.watch(path, ({ value: next }) => setValue(next as StudyProposalFormValues[K]))
    return value
}

// With one Data Partner there is nothing to choose between, unless that one cannot run the analysis:
// then the field has to be there to carry the error.
export function isAnalysisChoiceShown({ fusionSourceOrgSlugs }: Pick<StudyProposalFormValues, 'fusionSourceOrgSlugs'>) {
    return fusionSourceOrgSlugs.length > 0
}

/**
 * The Data Partners of the study being set up. The form stores one Data Partner that runs the
 * analysis (orgSlug) and the others (fusionSourceOrgSlugs); the researcher picks them as one list.
 */
export function useDataPartners(form: Form) {
    const fusion = useFusionOrgs()
    const capable = useStudyCapableOrgs()
    const isFusion = useWatched(form, 'isFusion')
    const analysisSlug = useWatched(form, 'orgSlug')
    const otherSlugs = useWatched(form, 'fusionSourceOrgSlugs')

    const capableSlugs = new Set(capable.orgs.map((org) => org.slug))
    const fusionOptions: Option[] = fusion.orgs.map((org) => ({ value: org.slug, label: org.name }))
    const chosen = new Set([analysisSlug, ...otherSlugs].filter(Boolean))
    // In the order of the list, not the order stored, so no Data Partner is shown as the first.
    const partnerSlugs = fusionOptions.filter((option) => chosen.has(option.value)).map((option) => option.value)

    const store = (partners: string[], preferred: string) => {
        // Only a Data Partner with a code environment can run the analysis.
        const canRun = partners.filter((slug) => capableSlugs.has(slug))
        const analysis = canRun.includes(preferred) ? preferred : (canRun[0] ?? '')
        form.setFieldValue('orgSlug', analysis)
        form.setFieldValue(
            'fusionSourceOrgSlugs',
            partners.filter((slug) => slug !== analysis),
        )
    }

    const setFusion = (checked: boolean) => {
        form.setFieldValue('isFusion', checked)
        // An ordinary study must not carry other Data Partners into the save.
        if (!checked) return form.setFieldValue('fusionSourceOrgSlugs', [])
        store(fusionOptions.some((option) => option.value === analysisSlug) ? [analysisSlug] : [], analysisSlug)
    }

    return {
        isLabEnabled: fusion.isLabEnabled,
        isFusion,
        setFusion,
        isLoading: capable.isLoading,
        singleOptions: capable.orgs.map((org) => ({ value: org.slug, label: org.name })),
        fusionOptions,
        partnerSlugs,
        setPartners: (partners: string[]) => store(partners, analysisSlug),
        // Moves the analysis between the chosen Data Partners; the list of them stays as it is.
        setAnalysis: (slug: string) => store(partnerSlugs, slug),
        analysisOptions: fusionOptions.filter((option) => chosen.has(option.value) && capableSlugs.has(option.value)),
        isAnalysisChoiceVisible: isAnalysisChoiceShown({ fusionSourceOrgSlugs: otherSlugs }),
    }
}
