'use client'

import { FC, useState } from 'react'
import { Group, Stack } from '@mantine/core'
import { useIDEFiles, type StudyCodeIDE } from '@/hooks/use-ide-files'
import { NO_CHANGES_MESSAGE, SELECT_MAIN_FILE_MESSAGE } from '@/components/study/submit-code-error'
import { EDIT_CODE_STEP, ProposalStepHeader } from '@/components/study/proposal-step-header'
import { IdeLaunchAction } from '@/components/study/launch-ide-control'
import { showsLaunchIdeControl } from '@/components/study/study-code-files'
import { YourFilesSection } from '@/components/study/your-files-section'
import { FeedbackAndNotesSection } from '@/components/study/feedback-and-notes'
import { CollaborativeResubmissionNoteSection } from '@/components/study/collaborative-resubmission-note-section'
import { CodeSubmissionPresence } from '@/components/study/code-submission-presence'
import type { CodeReviewFeedbackEntry } from '@/server/actions/review-feedback.actions'
import { useEditCodeResubmit } from '@/contexts/edit-code-resubmit'
import type { NavAction } from '@/lib/study-screen'
import { codeResubmissionNoteDocNameForVersion } from '@/lib/collaboration-documents'
import { EditStudyCodeFooter } from './edit-study-code-footer'

const FILES_DESCRIPTION = 'View and manage your code files. You can update files, delete them, or upload new ones.'

/**
 * Deliberately not ide.submitDisabledReason: its third clause refuses an unchanged workspace, and
 * a note-only resubmission is legitimate here. Mirrors the other two clauses so the copy matches
 * the Submit code page.
 */
export const resubmitBlockedReason = (ide: StudyCodeIDE) => {
    if (ide.files.length === 0) return NO_CHANGES_MESSAGE
    if (ide.mainFile === '') return SELECT_MAIN_FILE_MESSAGE
    return null
}

interface EditStudyCodeViewProps {
    studyId: string
    orgName: string
    feedbackEntries: CodeReviewFeedbackEntry[]
    studyHasCodeEnv: boolean
    /** Version the CODE resubmission note will take on submit. */
    noteVersion: number
    previousStep: NavAction
    viewOutputs?: NavAction
}

export const EditStudyCodeView: FC<EditStudyCodeViewProps> = ({
    studyId,
    orgName,
    feedbackEntries,
    studyHasCodeEnv,
    noteVersion,
    previousStep,
    viewOutputs,
}) => {
    const ide = useIDEFiles({ studyId })
    const { noteForm, isSaving, lastSavedAt, presence, websocketProvider, publishNoteProvider } = useEditCodeResubmit()
    const [submitAttempted, setSubmitAttempted] = useState(false)

    const blockedReason = resubmitBlockedReason(ide)
    // Derived rather than snapshotted at click time, so fixing the problem clears the message.
    const submitError = submitAttempted ? blockedReason : null

    const headerAction = (
        <Group gap="md">
            <CodeSubmissionPresence provider={presence.provider} />
            <IdeLaunchAction
                ide={ide}
                isVisible={showsLaunchIdeControl({ ide, showLaunchIde: studyHasCodeEnv })}
                showLockHelper={false}
            />
        </Group>
    )

    return (
        <Stack gap="xxl">
            {/* The files sit inside the step header's card, so Launch IDE rides in its header row
                rather than the one the Submit code page gives the Files card. */}
            <ProposalStepHeader stepLabel={EDIT_CODE_STEP.label} heading={EDIT_CODE_STEP.heading} action={headerAction}>
                <YourFilesSection
                    ide={ide}
                    dataPartnerName={orgName}
                    showLaunchIde={studyHasCodeEnv}
                    description={FILES_DESCRIPTION}
                    submitError={submitError}
                    layout="nested"
                />
            </ProposalStepHeader>

            <FeedbackAndNotesSection entries={feedbackEntries} alwaysExpandLatest />

            <CollaborativeResubmissionNoteSection
                studyId={studyId}
                docName={codeResubmissionNoteDocNameForVersion(studyId, noteVersion)}
                noteForm={noteForm}
                orgName={orgName}
                initialNote={noteForm.getInitialValues().resubmissionNote}
                websocketProvider={websocketProvider}
                autosaveStatus={{ isSaving, lastSavedAt }}
                onProviderReady={publishNoteProvider}
            />

            <EditStudyCodeFooter
                mainFileName={ide.mainFile}
                fileNames={ide.files}
                blockedReason={blockedReason}
                onSubmitAttempt={() => setSubmitAttempted(true)}
                filesEdited={ide.userEditedFiles}
                previousStep={previousStep}
                viewOutputs={viewOutputs}
            />
        </Stack>
    )
}
