'use client'

import { FC, type ReactNode } from 'react'
import { Anchor, Box, Group, Select, Stack, Text } from '@mantine/core'
import { type UseFormReturnType } from '@mantine/form'
import { type HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { ArrowSquareOutIcon } from '@phosphor-icons/react'
import { FormField, nativeFieldProps } from '@/components/form-field'
import { ProposalStepHeader } from '@/components/study/proposal-step-header'
import type { PageHeaderStep } from '@/components/page-header'
import { DatasetMultiSelect, useDatasetsLoadError } from '@/components/dataset-multi-select'
import {
    SaveStatusAnnouncer,
    SaveStatusIndicator,
    announcedSaveStatus,
    type SaveStatusValue,
} from '@/components/save-status'
import { useCollabFieldsSaveStatus } from '@/hooks/use-collab-fields-save-status'
import { useIsAwaitingSavedValues, type useYjsFormMap } from '@/hooks/use-yjs-form-map'
import { ExternalLinks } from '@/lib/routes'
import { languageLabels } from '@/lib/languages'
import type { Language } from '@/database/types'
import { ResearcherField } from './researcher-field'
import { DATASETS_FIELD_ID, PI_SELECT_ID } from './field-ids'
import { editableTextFields } from './field-config'
import { ProposalTextFieldEntry } from './collaborative-proposal-text-field'
import { datasetsDescription, proposalIntroText } from './copy'
import { type ProposalFormValues } from './schema'
import { ProposalTabs, type ProposalTabState } from './proposal-tabs'
import { fontWeight, semanticColor } from '@/theme/tokens'

export interface MemberOption {
    value: string
    label: string
}

interface ProposalFieldsSectionProps {
    studyId: string
    form: UseFormReturnType<ProposalFormValues>
    yjsForm: ReturnType<typeof useYjsFormMap>
    websocketProvider: HocuspocusProviderWebsocket | null
    /** "Submit proposal" on Step 2, "Edit proposal" on the revision page; the card is otherwise the same. */
    step: PageHeaderStep
    orgName: string
    /** Every Data Partner that reviews the proposal, as one name. Defaults to orgName. */
    reviewersName?: string
    language: Language
    members: MemberOption[]
    researcherName: string
    enclaveOrgSlug?: string
    /** Whether the viewer is the researcher who created the draft. Gates the Researcher row's guidance. */
    isDraftCreator?: boolean
    /** Step 2 only: the Explore example data link banner under the intro. */
    banner?: ReactNode
    /** Step 2 only: the Study proposal / Explore example data tabs, with this card's fields on the first. */
    tabs?: ProposalTabState
    explorePanel?: ReactNode
}

function useDatasetsField(
    form: UseFormReturnType<ProposalFormValues>,
    yjsForm: ReturnType<typeof useYjsFormMap>,
    enclaveOrgSlug?: string,
) {
    const onChange = (datasets: string[]) => {
        form.setFieldValue('datasets', datasets)
        yjsForm.pushField('datasets', datasets)
    }
    const onBlur = () => form.validateField('datasets')

    const loadError = useDatasetsLoadError(enclaveOrgSlug)

    return { onChange, onBlur, error: loadError ?? form.errors.datasets }
}

interface DatasetsOfInterestFieldProps {
    form: UseFormReturnType<ProposalFormValues>
    yjsForm: ReturnType<typeof useYjsFormMap>
    orgName: string
    enclaveOrgSlug?: string
    saveStatus: SaveStatusValue
    isAwaitingSavedValues: boolean
}

const DatasetsOfInterestField: FC<DatasetsOfInterestFieldProps> = ({
    form,
    yjsForm,
    orgName,
    enclaveOrgSlug,
    saveStatus,
    isAwaitingSavedValues,
}) => {
    const { onChange, onBlur, error } = useDatasetsField(form, yjsForm, enclaveOrgSlug)

    return (
        <FormField
            inputId={DATASETS_FIELD_ID}
            label="Dataset(s) of interest"
            required
            description={datasetsDescription(orgName)}
            error={error}
            validatesOnBlur
        >
            <Group align="center" gap="xxl">
                {/* 60% of the card's inner content width; the Paper's padding is already excluded. */}
                <Box w="60%">
                    <DatasetMultiSelect
                        id={DATASETS_FIELD_ID}
                        value={form.values.datasets}
                        onChange={onChange}
                        onBlur={onBlur}
                        error={error}
                        suppressOwnError
                        required
                        isAwaitingValue={isAwaitingSavedValues}
                        orgSlug={enclaveOrgSlug}
                        // The card removes placeholder text from every input.
                        placeholder=""
                    />
                </Box>
                <Anchor
                    href={ExternalLinks.dataCatalog}
                    target="_blank"
                    rel="noopener noreferrer"
                    size="sm"
                    c={semanticColor('link.default')}
                    fw={fontWeight.semibold}
                >
                    <Group gap="xxs" wrap="nowrap">
                        Explore data catalog
                        <ArrowSquareOutIcon size={16} weight="bold" />
                    </Group>
                </Anchor>
            </Group>
            <SaveStatusIndicator status={saveStatus} announce={false} />
        </FormField>
    )
}

function usePrincipalInvestigatorHandlers(
    form: UseFormReturnType<ProposalFormValues>,
    yjsForm: ReturnType<typeof useYjsFormMap>,
    members: MemberOption[],
) {
    // Cannot spread getInputProps('piName'): the Select's value is the piUserId while piName holds
    // the label, so the two are set together.
    const onChange = (id: string | null) => {
        const piUserId = id ?? ''
        const piName = members.find((member) => member.value === id)?.label ?? ''
        form.setFieldValue('piUserId', piUserId)
        form.setFieldValue('piName', piName)
        yjsForm.pushPI(piUserId, piName)
    }
    const onBlur = () => form.validateField('piName')

    return { onChange, onBlur }
}

interface PrincipalInvestigatorFieldProps {
    form: UseFormReturnType<ProposalFormValues>
    yjsForm: ReturnType<typeof useYjsFormMap>
    members: MemberOption[]
    saveStatus: SaveStatusValue
    isAwaitingSavedValues: boolean
}

const PrincipalInvestigatorField: FC<PrincipalInvestigatorFieldProps> = ({
    form,
    yjsForm,
    members,
    saveStatus,
    isAwaitingSavedValues,
}) => {
    const { onChange, onBlur } = usePrincipalInvestigatorHandlers(form, yjsForm, members)

    return (
        <FormField
            inputId={PI_SELECT_ID}
            label="Principal Investigator"
            required
            description="Select the Principal Investigator for this study."
            error={form.errors.piName}
            validatesOnBlur
        >
            <Box w="30%">
                <Select
                    id={PI_SELECT_ID}
                    aria-label="Principal Investigator"
                    placeholder=""
                    searchable
                    data={members}
                    value={form.values.piUserId || null}
                    disabled={isAwaitingSavedValues}
                    onChange={onChange}
                    onBlur={onBlur}
                    {...nativeFieldProps(form.errors.piName, { required: true, description: true })}
                />
            </Box>
            <SaveStatusIndicator status={saveStatus} announce={false} />
        </FormField>
    )
}

const SetupChoiceRow: FC<{ label: string; value: string }> = ({ label, value }) => (
    <Group gap="xs" wrap="nowrap">
        <Text component="dt" w={200} fz="sm" fw={fontWeight.bold} lh="var(--si-line-height-tight)">
            {label}
        </Text>
        <Text component="dd" m={0} fz="sm" lh="var(--si-line-height-normal)">
            {value}
        </Text>
    </Group>
)

// Fixed on Step 1, so shown as plain values rather than fields.
const SetupChoices: FC<{ partnersName: string; isSeveral: boolean; language: Language }> = ({
    partnersName,
    isSeveral,
    language,
}) => (
    <Stack component="dl" gap="xl" m={0}>
        <SetupChoiceRow label={isSeveral ? 'Data Partners' : 'Data Partner'} value={partnersName} />
        <SetupChoiceRow label="Programming language" value={languageLabels[language]} />
    </Stack>
)

type ProposalFieldListProps = Pick<
    ProposalFieldsSectionProps,
    | 'studyId'
    | 'form'
    | 'yjsForm'
    | 'websocketProvider'
    | 'orgName'
    | 'members'
    | 'researcherName'
    | 'enclaveOrgSlug'
    | 'isDraftCreator'
> & { datasetsSaveStatus: SaveStatusValue; piSaveStatus: SaveStatusValue; isAwaitingSavedValues: boolean }

const ProposalFieldList: FC<ProposalFieldListProps> = ({
    studyId,
    form,
    yjsForm,
    websocketProvider,
    orgName,
    members,
    researcherName,
    enclaveOrgSlug,
    isDraftCreator = false,
    datasetsSaveStatus,
    piSaveStatus,
    isAwaitingSavedValues,
}) => (
    <Stack gap="xxl">
        <Stack gap="xl">
            <DatasetsOfInterestField
                form={form}
                yjsForm={yjsForm}
                orgName={orgName}
                enclaveOrgSlug={enclaveOrgSlug}
                saveStatus={datasetsSaveStatus}
                isAwaitingSavedValues={isAwaitingSavedValues}
            />

            {editableTextFields.map((field) => (
                <ProposalTextFieldEntry
                    key={field.id}
                    field={field}
                    form={form}
                    studyId={studyId}
                    websocketProvider={websocketProvider}
                />
            ))}

            <PrincipalInvestigatorField
                form={form}
                yjsForm={yjsForm}
                members={members}
                saveStatus={piSaveStatus}
                isAwaitingSavedValues={isAwaitingSavedValues}
            />
        </Stack>

        <ResearcherField researcherName={researcherName} orgName={orgName} isDraftCreator={isDraftCreator} />
    </Stack>
)

// One card for Step 2 and Edit proposal (OTTER-691, OTTER-762). It takes the page's form and
// collaboration handles as props rather than reading either page's context, so the two cannot
// drift apart again.
export const ProposalFieldsSection: FC<ProposalFieldsSectionProps> = ({
    step,
    orgName,
    reviewersName = orgName,
    language,
    banner,
    tabs,
    explorePanel,
    ...fields
}) => {
    const { form, yjsForm } = fields
    // Datasets and PI write into the one proposal-fields Yjs doc, unlike the rich-text editors,
    // which each own a document and report their own status from inside the editor (OTTER-748).
    const saveStatusFor = useCollabFieldsSaveStatus(yjsForm)
    const datasetsSaveStatus = saveStatusFor('datasets', form.errors.datasets)
    const piSaveStatus = saveStatusFor('piName', form.errors.piName)

    // One provider behind both, so a live region on each would have a screen reader read
    // "All changes saved" twice per save cycle. They stay visual and announce from here
    // once (OTTER-675); the editors keep their own regions.
    const fieldsAnnouncedStatus = announcedSaveStatus([datasetsSaveStatus, piSaveStatus])

    // Datasets and PI share the one doc, so they unlock together.
    const isAwaitingSavedValues = useIsAwaitingSavedValues(yjsForm)

    const intro = proposalIntroText(reviewersName)

    return (
        <Stack gap="xxl">
            <SaveStatusAnnouncer status={fieldsAnnouncedStatus} />
            {/* No study title anywhere in the card: Step 1 owns it (OTTER-690) and the card forbids
                repeating it as body text. */}
            <ProposalStepHeader stepLabel={step.label} heading={step.heading} hasRule={!tabs}>
                <ProposalTabs tabs={tabs} explorePanel={explorePanel}>
                    <Stack gap="lg">
                        <Text>{intro}</Text>
                        {banner}
                        <Stack gap="xl">
                            <SetupChoices
                                partnersName={reviewersName}
                                isSeveral={reviewersName !== orgName}
                                language={language}
                            />
                            <ProposalFieldList
                                {...fields}
                                orgName={orgName}
                                datasetsSaveStatus={datasetsSaveStatus}
                                piSaveStatus={piSaveStatus}
                                isAwaitingSavedValues={isAwaitingSavedValues}
                            />
                        </Stack>
                    </Stack>
                </ProposalTabs>
            </ProposalStepHeader>
        </Stack>
    )
}
