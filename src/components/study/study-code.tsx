'use client'

import { useCallback, useRef, useState, type FC, type ReactNode } from 'react'
import { type StudyCodeIDE, useIDEFiles } from '@/hooks/use-ide-files'
import { Button, Group, Stack, Text } from '@mantine/core'
import { useDisclosure } from '@mantine/hooks'
import type { StepNav } from '@/lib/study-screen'
import { SubmitConfirmationModal } from '@/components/modals/submit-confirmation-modal'
import { SaveStatusIndicator } from '@/components/save-status'
import { StudyAgreementPreparingNotice } from '@/components/legal/study-agreement-preparing-notice'
import { blocksStudyWork } from '@/schema/legal-document'
import { useStudyAgreementStatus } from '@/components/legal/require-study-agreement'
import { StepNavigation } from './step-navigation'
import { SUBMIT_CODE_ERROR_ID } from './submit-code-error'
import { ProposalStepHeader, SUBMIT_CODE_STEP } from './proposal-step-header'
import { SubmitCodeFaq } from './submit-code-faq'
import { YourFilesSection } from './your-files-section'
import { FusionSourceCodeSection } from './fusion-source-code-section'
import { useFusionSourceCode } from '@/hooks/use-fusion-source-code'
import { listNames } from '@/lib/utils'
import { fontWeight } from '@/theme/tokens'
import { submitCodeModalCopy } from '@/app/[orgSlug]/study/[studyId]/proposal/copy'

interface StudyCodeProps {
    studyId: string
    dataPartnerName: string
    isFirstVisit: boolean
    /** Null when Vimeo couldn't be reached; the FAQ then omits the duration badge. */
    videoDurationMinutes: number | null
    /**
     * False once the round has been submitted: the whole page goes view-only (OTTER-693). Required
     * rather than defaulted, so a new mount has to decide rather than silently reopening the defect.
     */
    isEditable: boolean
    /** A fusion study also collects code for each additional Data Partner. */
    isFusion?: boolean
    nav: StepNav
    onSubmitSuccess?: () => void
    /** "Also editing" badges for the step header (OTTER-753). */
    presence?: ReactNode
}

const SubmitCodeIntro: FC<{ dataPartnerName: string }> = ({ dataPartnerName }) => (
    <Text data-testid="submit-code-intro">
        Develop and test code in the SafeInsights IDE (Integrated Development Environment) with preloaded example data
        from {dataPartnerName}. The IDE opens in a new tab, and newly created files appear here automatically. When
        ready,{' '}
        <Text span fw={fontWeight.semibold}>
            return here, select your main file, and submit the code for review
        </Text>
        .
    </Text>
)

const fusionSourcesDescription = (destinationName: string) =>
    `The files above run at ${destinationName}. Each additional Data Partner runs its own code, which is submitted for review together with them.`

type SubmitCodeActionProps = {
    isVisible: boolean
    ide: StudyCodeIDE
    isBlockedByAgreement: boolean
    onSubmitClick: () => void
}

// Saving and submitting go together: a view-only page has nothing to save either.
const SubmitCodeAction: FC<SubmitCodeActionProps> = ({ isVisible, ide, isBlockedByAgreement, onSubmitClick }) => {
    if (!isVisible) return null

    return (
        <Group gap="md" wrap="nowrap" align="center" data-testid="submit-row">
            <SaveStatusIndicator status={ide.saveStatus} />
            {/* The legal gate is the one reason that disables: no amount of editing clears it, and
                the notice above already states it. Every other reason validates on click instead, so
                it can be named. aria-describedby keeps that reason reachable on tabbing back. */}
            <Button
                disabled={isBlockedByAgreement}
                loading={ide.isDirectSubmitting}
                onClick={onSubmitClick}
                aria-describedby={SUBMIT_CODE_ERROR_ID}
            >
                Submit code for review
            </Button>
        </Group>
    )
}

type SubmitCodeFooterProps = {
    studyId: string
    nav: StepNav
    ide: StudyCodeIDE
    isEditable: boolean
    isBlockedByAgreement: boolean
    onSubmitClick: () => void
}

// Submitting opens a modal rather than navigating, so it rides in as the form-owned action beside
// the nav table's "Previous step" instead of laying out a second row. View-only leaves that slot
// empty, and "Previous step" keeps the row from being blank.
const SubmitCodeFooter: FC<SubmitCodeFooterProps> = ({
    studyId,
    nav,
    ide,
    isEditable,
    isBlockedByAgreement,
    onSubmitClick,
}) => (
    <Stack w="100%">
        <StudyAgreementPreparingNotice studyId={studyId} consequence="You cannot submit code" isVisible={isEditable} />
        <StepNavigation
            nav={nav}
            formAction={
                <SubmitCodeAction
                    isVisible={isEditable}
                    ide={ide}
                    isBlockedByAgreement={isBlockedByAgreement}
                    onSubmitClick={onSubmitClick}
                />
            }
        />
    </Stack>
)

export const StudyCode = ({
    studyId,
    dataPartnerName,
    isFirstVisit,
    videoDurationMinutes,
    isEditable,
    isFusion = false,
    nav,
    onSubmitSuccess,
    presence,
}: StudyCodeProps) => {
    const [confirmOpen, { open: openConfirm, close: closeConfirm }] = useDisclosure(false)
    const [submitAttempted, setSubmitAttempted] = useState(false)
    const footerRef = useRef<HTMLDivElement>(null)

    /**
     * A failed submission drops the confirmation and brings the button back into view, so the
     * retry the toast suggests is one click away rather than a scroll away. Guarded because
     * scrollIntoView is not implemented in the test DOM.
     */
    const handleSubmitError = useCallback(() => {
        closeConfirm()
        footerRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' })
    }, [closeConfirm])

    const fusion = useFusionSourceCode({ studyId, isFusion })
    // The code of a fusion study goes to every Data Partner at once.
    const submittedTo = listNames([dataPartnerName, ...fusion.sources.map((source) => source.name)].sort())
    const ide = useIDEFiles({ studyId, onSubmitSuccess, onSubmitError: handleSubmitError, fusion })

    // Read here rather than inside useIDEFiles: the IDE hook has no other reason to know about
    // legal documents, and the notice beside the button already carries the explanation.
    const { status: agreementStatus } = useStudyAgreementStatus(studyId)
    const isBlockedByAgreement = blocksStudyWork(agreementStatus)

    // Derived rather than snapshotted at click time, so the message tracks the same data the button
    // does: fix the problem and it goes, break it again and it comes back.
    const submitError = submitAttempted ? ide.submitDisabledReason : null

    // The card's rule: the button always clicks, and a blocked attempt says why.
    const handleSubmitClick = () => {
        if (!isEditable) return
        setSubmitAttempted(true)
        if (ide.submitDisabledReason) return

        openConfirm()
    }

    return (
        <>
            <Stack gap="xxl">
                {/* No studyTitle: the card forbids repeating the title as body text here. The
                    header's rule only draws when something follows it, which the children below do. */}
                <ProposalStepHeader
                    stepLabel={SUBMIT_CODE_STEP.label}
                    heading={SUBMIT_CODE_STEP.heading}
                    action={presence}
                >
                    <Stack gap="lg">
                        <SubmitCodeIntro dataPartnerName={dataPartnerName} />
                        <SubmitCodeFaq
                            dataPartnerName={dataPartnerName}
                            isFirstVisit={isFirstVisit}
                            videoDurationMinutes={videoDurationMinutes}
                        />
                    </Stack>
                </ProposalStepHeader>

                <YourFilesSection
                    ide={ide}
                    dataPartnerName={dataPartnerName}
                    submitError={submitError}
                    isEditable={isEditable}
                />

                <FusionSourceCodeSection
                    fusion={fusion}
                    description={fusionSourcesDescription(dataPartnerName)}
                    isEditable={isEditable}
                />

                <div ref={footerRef}>
                    <SubmitCodeFooter
                        studyId={studyId}
                        nav={nav}
                        ide={ide}
                        isEditable={isEditable}
                        isBlockedByAgreement={isBlockedByAgreement}
                        onSubmitClick={handleSubmitClick}
                    />
                </div>
            </Stack>

            <SubmitConfirmationModal
                isOpen={confirmOpen}
                onClose={closeConfirm}
                onConfirm={ide.submitDirectly}
                isSubmitting={ide.isDirectSubmitting}
                {...submitCodeModalCopy(submittedTo)}
            />
        </>
    )
}
