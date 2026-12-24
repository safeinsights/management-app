import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getStudyAction } from '@/server/actions/study.actions'
import { getProposalFeedbackForStudyAction } from '@/server/actions/review-feedback.actions'
import { getUsersForOrgId, upcomingResubmissionNoteVersion } from '@/server/db/queries'
import { sessionFromClerk } from '@/server/clerk'
import { isSessionOrgMember } from '@/lib/utils'
import { reviewingPartnersName } from '@/lib/studies'
import { StudyPageHeader } from '@/components/study/study-page-header'
import { EDIT_PROPOSAL_STEP } from '@/components/study/proposal-step-header'
import { EditResubmitProvider } from '@/contexts/edit-resubmit'
import { Routes } from '@/lib/routes'
import { researcherPageGuard } from '../researcher-page-guard'
import { EditResubmitForm } from './form'

export const metadata: Metadata = { title: EDIT_PROPOSAL_STEP.heading }

export default async function StudyEditAndResubmitRoute(props: {
    params: Promise<{ studyId: string; orgSlug: string }>
}) {
    const { studyId, orgSlug } = await props.params

    const guard = await researcherPageGuard(
        await getStudyAction({ studyId }),
        orgSlug,
        studyId,
        Routes.studyEditAndResubmit,
    )
    if (!guard.ok) return guard.render
    const { study } = guard

    if (study.status !== 'CHANGE-REQUESTED') return notFound()

    // OTTER-497: gate on lab membership, not authorship. The guard also lets in an SI admin, on
    // `manage all`.
    const session = await sessionFromClerk()
    if (!session) return notFound()
    if (!isSessionOrgMember(session, study.submittedByOrgId)) return notFound()

    // Resolved server-side: the browser only knows the viewer's Clerk id, not the database user
    // id researcherId records.
    const isDraftCreator = session.user.id === study.researcherId

    const entriesResult = await getProposalFeedbackForStudyAction({ studyId })
    if ('error' in entriesResult) return notFound()
    const entries = entriesResult

    const labMembers = await getUsersForOrgId(study.submittedByOrgId)
    const memberOptions = labMembers.map((m) => ({ value: m.id, label: m.fullName }))

    const noteVersion = await upcomingResubmissionNoteVersion(studyId)
    const initialNote = study.proposalResubmissionNoteDraft ?? ''

    return (
        <EditResubmitProvider
            studyId={studyId}
            initialNote={initialNote}
            draftData={{
                title: study.title ?? '',
                piName: study.piName,
                piUserId: study.piUserId ?? '',
                datasets: study.datasets ?? undefined,
                researchQuestions: study.researchQuestions ? JSON.stringify(study.researchQuestions) : undefined,
                projectSummary: study.projectSummary ? JSON.stringify(study.projectSummary) : undefined,
                impact: study.impact ? JSON.stringify(study.impact) : undefined,
                additionalNotes: study.additionalNotes ? JSON.stringify(study.additionalNotes) : undefined,
            }}
        >
            <EditResubmitForm
                header={<StudyPageHeader study={study} step={EDIT_PROPOSAL_STEP} />}
                orgName={study.orgName}
                reviewersName={reviewingPartnersName(study)}
                language={study.language}
                members={memberOptions}
                researcherName={study.createdBy}
                researcherId={study.researcherId}
                enclaveOrgSlug={study.orgSlug}
                feedbackEntries={entries}
                noteVersion={noteVersion}
                initialNote={initialNote}
                studyTitle={study.title}
                isDraftCreator={isDraftCreator}
            />
        </EditResubmitProvider>
    )
}
