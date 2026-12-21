'use client'

import { FC, type ChangeEvent } from 'react'
import { Stack, Text } from '@mantine/core'
import { UseFormReturnType } from '@mantine/form'
import { ProposalStepHeader, SET_UP_STUDY_STEP } from '@/components/study/proposal-step-header'
import { StudyProposalFormValues } from '@/schema/study-request'
import { StudyTitleField } from './fields/study-title-field'
import { DataPartnerField } from './fields/data-partner-field'
import { FusionField } from './fields/fusion-field'
import { ProgrammingLanguageField } from './fields/programming-language-field'
import type { SetupFormLocks } from './use-setup-form'

const INTRO = 'Name your study and select a Data Partner so your proposal goes to the right organization for review.'

interface SetupFormProps extends SetupFormLocks {
    form: UseFormReturnType<StudyProposalFormValues>
    titleValue: string
    titleError: string | undefined
    onTitleChange: (event: ChangeEvent<HTMLInputElement>) => void
    onTitleBlur: () => void
    lockedOrgName?: string
    lockedLanguageLabel?: string
    lockedFusionSourceNames?: string[]
    isIntroVisible: boolean
}

const SetupIntro: FC<{ isVisible: boolean }> = ({ isVisible }) => {
    if (!isVisible) return null

    return <Text>{INTRO}</Text>
}

export const SetupForm: FC<SetupFormProps> = ({
    form,
    titleValue,
    titleError,
    onTitleChange,
    onTitleBlur,
    isTitleLocked,
    isOrgLocked,
    isLanguageLocked,
    lockedOrgName,
    lockedLanguageLabel,
    lockedFusionSourceNames = [],
    isIntroVisible,
}) => {
    // Every Data Partner of a saved fusion study, in one list. Empty for an ordinary study.
    const lockedPartnerNames =
        lockedFusionSourceNames.length > 0 ? [lockedOrgName ?? '', ...lockedFusionSourceNames] : []

    return (
        <ProposalStepHeader stepLabel={SET_UP_STUDY_STEP.label} heading={SET_UP_STUDY_STEP.heading}>
            <Stack gap="lg">
                <SetupIntro isVisible={isIntroVisible} />
                <Stack gap="xl">
                    <StudyTitleField
                        value={titleValue}
                        error={titleError}
                        onChange={onTitleChange}
                        onBlur={onTitleBlur}
                        isLocked={isTitleLocked}
                    />
                    <FusionField form={form} isLocked={isOrgLocked} lockedPartnerNames={lockedPartnerNames} />
                    <DataPartnerField
                        form={form}
                        isLocked={isOrgLocked}
                        lockedOrgName={lockedOrgName}
                        isLockedFusion={lockedPartnerNames.length > 0}
                    />
                    <ProgrammingLanguageField
                        form={form}
                        isLocked={isLanguageLocked}
                        lockedLanguageLabel={lockedLanguageLabel}
                    />
                </Stack>
            </Stack>
        </ProposalStepHeader>
    )
}
