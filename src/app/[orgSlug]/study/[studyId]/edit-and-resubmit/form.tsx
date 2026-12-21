'use client'

import { FC, type ReactNode } from 'react'
import { useParams } from 'next/navigation'
import { useEditResubmit } from '@/contexts/edit-resubmit'
import type { Language } from '@/database/types'
import { proposalResubmissionNoteDocNameForVersion } from '@/lib/collaboration-documents'
import type { ProposalFeedbackEntry } from '@/server/actions/review-feedback.actions'
import { FeedbackAndNotesSection } from '@/components/study/feedback-and-notes'
import { EDIT_PROPOSAL_STEP } from '@/components/study/proposal-step-header'
import { CollaborativeResubmissionNoteSection } from '@/components/study/collaborative-resubmission-note-section'
import { useSubmissionRedirectListener } from '@/hooks/use-submission-redirect-listener'
import { StudyKickOutProvider } from '@/hooks/use-study-status-on-reconnect'
import {
    ProposalFieldsSection,
    type MemberOption,
} from '@/app/[orgSlug]/study/[studyId]/proposal/proposal-fields-section'
import { EditResubmitFooter } from './footer'
import { PageLayout } from '@/components/page-layout'

// Co-editable by the whole lab; once any member resubmits the study leaves CHANGE-REQUESTED and
// the rest must be kicked out.
const RESUBMIT_EDITABLE_STATUSES = ['CHANGE-REQUESTED'] as const

interface EditResubmitFormProps {
    header: ReactNode
    orgName: string
    /** Every Data Partner that reviews the proposal, as one name. Defaults to orgName. */
    reviewersName?: string
    language: Language
    members: MemberOption[]
    researcherName: string
    researcherId: string
    enclaveOrgSlug?: string
    feedbackEntries: ProposalFeedbackEntry[]
    noteVersion: number
    initialNote: string
    /** The persisted `study.title`; read for the reviewer preview, never edited here (OTTER-762). */
    studyTitle?: string | null
    /** Whether the viewer is the researcher who created the study. Gates the Researcher row. */
    isDraftCreator?: boolean
}

export const EditResubmitForm: FC<EditResubmitFormProps> = ({
    header,
    orgName,
    reviewersName = orgName,
    language,
    members,
    researcherName,
    researcherId,
    enclaveOrgSlug,
    feedbackEntries,
    noteVersion,
    initialNote,
    studyTitle,
    isDraftCreator = false,
}) => {
    const { studyId, form, noteForm, isSavingNote, noteLastSavedAt, publishNoteProvider, websocketProvider, yjsForm } =
        useEditResubmit()
    const { orgSlug } = useParams<{ orgSlug: string }>()

    useSubmissionRedirectListener({ orgSlug, studyId, types: ['proposal-submitted'] })

    return (
        <StudyKickOutProvider
            studyId={studyId}
            orgSlug={orgSlug}
            editableStatuses={RESUBMIT_EDITABLE_STATUSES}
            redirectTarget="studySubmitted"
        >
            <PageLayout header={header}>
                <ProposalFieldsSection
                    studyId={studyId}
                    form={form}
                    yjsForm={yjsForm}
                    websocketProvider={websocketProvider}
                    step={EDIT_PROPOSAL_STEP}
                    orgName={orgName}
                    reviewersName={reviewersName}
                    language={language}
                    members={members}
                    researcherName={researcherName}
                    enclaveOrgSlug={enclaveOrgSlug}
                    isDraftCreator={isDraftCreator}
                />

                <FeedbackAndNotesSection entries={feedbackEntries} />

                <CollaborativeResubmissionNoteSection
                    studyId={studyId}
                    docName={proposalResubmissionNoteDocNameForVersion(studyId, noteVersion)}
                    noteForm={noteForm}
                    orgName={orgName}
                    initialNote={initialNote}
                    websocketProvider={websocketProvider}
                    autosaveStatus={{ isSaving: isSavingNote, lastSavedAt: noteLastSavedAt }}
                    onProviderReady={publishNoteProvider}
                />

                <EditResubmitFooter
                    researcherName={researcherName}
                    researcherId={researcherId}
                    enclaveOrgSlug={enclaveOrgSlug}
                    orgName={reviewersName}
                    studyTitle={studyTitle}
                />
            </PageLayout>
        </StudyKickOutProvider>
    )
}
