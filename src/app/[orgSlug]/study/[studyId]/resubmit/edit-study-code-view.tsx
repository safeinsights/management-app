'use client'

import { FC, useState } from 'react'
import { Group, Stack } from '@mantine/core'
import { useIDEFiles, type StudyCodeIDE } from '@/hooks/use-ide-files'
import { NO_CHANGES_MESSAGE, SELECT_MAIN_FILE_MESSAGE, SubmitCodeError } from '@/components/study/submit-code-error'
import { EDIT_CODE_STEP, ProposalStepHeader } from '@/components/study/proposal-step-header'
import { IdeLaunchAction } from '@/components/study/launch-ide-control'
import { showsLaunchIdeControl } from '@/components/study/study-code-files'
import { YourFilesSection } from '@/components/study/your-files-section'
import { FeedbackAndNotesSection } from '@/components/study/feedback-and-notes'
import { CollaborativeResubmissionNoteSection } from '@/components/study/collaborative-resubmission-note-section'
import { CodeSubmissionPresence } from '@/components/study/code-submission-presence'
import { FusionSourceCodeSection } from '@/components/study/fusion-source-code-section'
import { useFusionSourceCode, type FusionSourceCode } from '@/hooks/use-fusion-source-code'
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

const SOURCES_DESCRIPTION = 'Update the code of each Data Partner that asked for changes.'
const SOURCES_NOT_LOADED = 'The code files have not loaded yet. Try again in a moment.'

/** The sources' list arrives after the page, and a resubmission must not go out without them. */
export const sourcesBlockedReason = (
    fusion: Pick<FusionSourceCode, 'sources' | 'disabledReason'>,
    sourceSlugs: string[],
) => (fusion.sources.length < sourceSlugs.length ? SOURCES_NOT_LOADED : fusion.disabledReason)

/** One reviewer's feedback; only a fusion study has several, and only then do they need a title. */
export type FeedbackThread = { orgSlug: string; title?: string; entries: CodeReviewFeedbackEntry[] }

type SourcesSubmitErrorProps = { isVisible: boolean; message: string | null }

// The files card reports a blocked submit when it is on the page.
const SourcesSubmitError: FC<SourcesSubmitErrorProps> = ({ isVisible, message }) => {
    if (!isVisible) return null

    return <SubmitCodeError message={message} />
}

interface EditStudyCodeViewProps {
    studyId: string
    orgName: string
    feedbackThreads: FeedbackThread[]
    /** False when only sources of a fusion study asked for changes. */
    includesOwnCode: boolean
    sourceSlugs: string[]
    studyHasCodeEnv: boolean
    /** Version the CODE resubmission note will take on submit. */
    noteVersion: number
    previousStep: NavAction
    viewOutputs?: NavAction
}

export const EditStudyCodeView: FC<EditStudyCodeViewProps> = ({
    studyId,
    orgName,
    feedbackThreads,
    includesOwnCode,
    sourceSlugs,
    studyHasCodeEnv,
    noteVersion,
    previousStep,
    viewOutputs,
}) => {
    const ide = useIDEFiles({ studyId })
    const fusion = useFusionSourceCode({ studyId, isFusion: sourceSlugs.length > 0, onlySlugs: sourceSlugs })
    const {
        orgName: resubmittedTo,
        noteForm,
        isSaving,
        lastSavedAt,
        presence,
        websocketProvider,
        publishNoteProvider,
    } = useEditCodeResubmit()
    const [submitAttempted, setSubmitAttempted] = useState(false)

    const ownBlockedReason = includesOwnCode ? resubmitBlockedReason(ide) : null
    const blockedReason = ownBlockedReason ?? sourcesBlockedReason(fusion, sourceSlugs)
    // Derived rather than snapshotted at click time, so fixing the problem clears the message.
    const submitError = submitAttempted ? blockedReason : null
    const ownCode = includesOwnCode ? { mainFileName: ide.mainFile, fileNames: ide.files } : {}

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
                    showsFiles={includesOwnCode}
                />
            </ProposalStepHeader>

            <FusionSourceCodeSection
                fusion={fusion}
                description={SOURCES_DESCRIPTION}
                isEditable
                error={<SourcesSubmitError isVisible={!includesOwnCode} message={submitError} />}
            />

            {feedbackThreads.map((thread) => (
                <FeedbackAndNotesSection
                    key={thread.orgSlug}
                    title={thread.title}
                    entries={thread.entries}
                    alwaysExpandLatest
                />
            ))}

            <CollaborativeResubmissionNoteSection
                studyId={studyId}
                docName={codeResubmissionNoteDocNameForVersion(studyId, noteVersion)}
                noteForm={noteForm}
                orgName={resubmittedTo}
                initialNote={noteForm.getInitialValues().resubmissionNote}
                websocketProvider={websocketProvider}
                autosaveStatus={{ isSaving, lastSavedAt }}
                onProviderReady={publishNoteProvider}
            />

            <EditStudyCodeFooter
                code={{ ...ownCode, fusionSources: fusion.submission }}
                blockedReason={blockedReason}
                onSubmitAttempt={() => setSubmitAttempted(true)}
                filesEdited={ide.userEditedFiles}
                previousStep={previousStep}
                viewOutputs={viewOutputs}
            />
        </Stack>
    )
}
