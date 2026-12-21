import type { Metadata } from 'next'
import { getDraftStudyAction } from '@/server/actions/study-proposal.actions'
import { getUsersForOrgId, hasUserViewed } from '@/server/db/queries'
import { sessionFromClerk } from '@/server/clerk'
import { notFound, redirect } from 'next/navigation'
import { Routes } from '@/lib/routes'
import { researcherPageGuard } from '../researcher-page-guard'
import { ProposalForm } from './form'
import { ProposalProvider } from '@/contexts/proposal'
import { StudyPageHeader } from '@/components/study/study-page-header'
import { SUBMIT_PROPOSAL_STEP } from '@/components/study/proposal-step-header'
import { reviewingPartnersName } from '@/lib/studies'
import { countCharacters } from '@/lib/field-limits'
import { STUDY_TITLE_MAX_CHARACTERS } from '@/schema/study-request'
import { PageLayout } from '@/components/page-layout'
import { EXPLORE_DATA_BANNER_SUBJECT, SUBMIT_CODE_FAQ_SUBJECT } from '@/lib/audit-subjects'
import { IDE_ONBOARDING_VIDEO_URL } from '@/lib/config'
import { fetchVideoDurationMinutes } from '@/server/vimeo'

export const metadata: Metadata = { title: SUBMIT_PROPOSAL_STEP.heading }

export default async function StudyProposalRoute(props: { params: Promise<{ studyId: string; orgSlug: string }> }) {
    const { studyId, orgSlug } = await props.params

    const result = await getDraftStudyAction({ studyId })

    if ('error' in result) {
        return notFound()
    }

    if (result.status !== 'DRAFT' && result.status !== 'CHANGE-REQUESTED') {
        redirect(Routes.studyReview({ orgSlug, studyId }))
    }

    // A CHANGE-REQUESTED study belongs on /edit-and-resubmit; redirecting here lets
    // ProposalProvider below be unconditionally DRAFT (OTTER-690).
    if (result.status === 'CHANGE-REQUESTED') {
        redirect(Routes.studyEditAndResubmit({ orgSlug, studyId }))
    }

    const guard = await researcherPageGuard(result, orgSlug, studyId, Routes.studyProposal)
    if (!guard.ok) return guard.render

    // Step 2 has no title field, so a blank or over-cap title can only be fixed on Step 1
    // (OTTER-690, OTTER-737).
    if (!result.title?.trim() || countCharacters(result.title) > STUDY_TITLE_MAX_CHARACTERS) {
        redirect(Routes.studyEdit({ orgSlug, studyId }))
    }

    // Resolved server-side: the browser only knows the viewer's Clerk id, not the database user
    // id researcherId records.
    const session = await sessionFromClerk()
    const isDraftCreator = !!session && session.user.id === result.researcherId

    const labMembers = await getUsersForOrgId(result.submittedByOrgId)
    const memberOptions = labMembers.map((m) => ({ value: m.id, label: m.fullName }))

    // Read on the server so the banner and the Explore FAQ render in their final state on first
    // paint. Both records are the caller's own history.
    const [hasViewedFaq, hasViewedExploreBanner, videoDurationMinutes] = await Promise.all([
        session ? hasUserViewed(session.user.id, SUBMIT_CODE_FAQ_SUBJECT) : true,
        session ? hasUserViewed(session.user.id, EXPLORE_DATA_BANNER_SUBJECT) : true,
        fetchVideoDurationMinutes(IDE_ONBOARDING_VIDEO_URL),
    ])

    return (
        <PageLayout header={<StudyPageHeader study={result} step={SUBMIT_PROPOSAL_STEP} />}>
            <ProposalProvider
                studyId={studyId}
                draftData={{
                    title: result.title ?? '',
                    piName: result.piName,
                    piUserId: result.piUserId ?? '',
                    datasets: result.datasets ?? undefined,
                    researchQuestions: result.researchQuestions ? JSON.stringify(result.researchQuestions) : undefined,
                    projectSummary: result.projectSummary ? JSON.stringify(result.projectSummary) : undefined,
                    impact: result.impact ? JSON.stringify(result.impact) : undefined,
                    additionalNotes: result.additionalNotes ? JSON.stringify(result.additionalNotes) : undefined,
                }}
            >
                <ProposalForm
                    orgName={result.orgName}
                    reviewersName={reviewingPartnersName(result)}
                    language={result.language}
                    members={memberOptions}
                    researcherName={result.researcherName}
                    researcherId={result.researcherId}
                    enclaveOrgSlug={result.orgSlug}
                    studyTitle={result.title}
                    isDraftCreator={isDraftCreator}
                    isFaqFirstVisit={!hasViewedFaq}
                    videoDurationMinutes={videoDurationMinutes}
                    isExploreBannerFirstVisit={!hasViewedExploreBanner}
                />
            </ProposalProvider>
        </PageLayout>
    )
}
