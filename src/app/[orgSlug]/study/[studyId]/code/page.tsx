import type { Metadata } from 'next'
import { StudyPageHeader } from '@/components/study/study-page-header'
import { SUBMIT_CODE_STEP } from '@/components/study/proposal-step-header'
import { getDraftStudyAction } from '@/server/actions/study-proposal.actions'
import { redirect } from 'next/navigation'
import { CodeUploadPage } from './code-upload'
import {
    canResearcherSubmitCodeForReview,
    codeSubmissionNav,
    isCodeResubmissionInDraft,
    projectStudyState,
} from '@/lib/study-screen'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { Routes } from '@/lib/routes'
import { hasUserViewed } from '@/server/db/queries'
import { SUBMIT_CODE_FAQ_SUBJECT } from '@/lib/audit-subjects'
import { sessionFromClerk } from '@/server/clerk'
import { ensureStarterCodePreloadAction } from '@/server/actions/workspaces.actions'
import logger from '@/lib/logger'
import { IDE_ONBOARDING_VIDEO_URL } from '@/lib/config'
import { fetchVideoDurationMinutes } from '@/server/vimeo'
import { researcherPageGuard } from '../researcher-page-guard'
import { currentDb } from '@/server/request-context'
import { PageLayout } from '@/components/page-layout'

export async function generateMetadata(): Promise<Metadata> {
    return { title: 'Study code' }
}

export default async function StudyCodeUploadRoute(props: { params: Promise<{ studyId: string; orgSlug: string }> }) {
    const { studyId, orgSlug } = await props.params

    const result = await getDraftStudyAction({ studyId })

    if ('error' in result) {
        redirect(Routes.studyView({ orgSlug, studyId }))
    }

    const guard = await researcherPageGuard(result, orgSlug, studyId, Routes.studyCode)
    if (!guard.ok) return guard.render

    if (!result.language) {
        redirect(Routes.studyEdit({ orgSlug, studyId }))
    }

    // OTTER-693: a submitted round is view-only, because the confirmation modal promised it would be.
    // study.status stays APPROVED through submission, so the answer lives on the job statuses.
    const raw = await rawStudyStateForStudy(studyId, currentDb())
    const state = raw ? projectStudyState(raw) : null
    if (state && isCodeResubmissionInDraft(state)) {
        redirect(Routes.studyResubmit({ orgSlug, studyId }))
    }
    const isEditable = !!state && canResearcherSubmitCodeForReview(state)

    // OTTER-693: the Data Partner's template has to be in the workspace before the table renders.
    // Best-effort: the copy reads from S3, and a study whose starter code is missing should still
    // get a working page rather than an error. The action no-ops on a closed round anyway; skipping
    // it here just saves re-projecting the study state we already hold.
    if (isEditable) {
        const preload = await ensureStarterCodePreloadAction({ studyId })
        if ('error' in preload) logger.warn(`starter-code pre-load skipped for study ${studyId}: ${preload.error}`)
    }

    // Read on the server so the FAQ renders in its final state on first paint rather than popping
    // open after hydration. getDraftStudyAction has already authorized the view; this only ever
    // reads the caller's own history.
    const session = await sessionFromClerk()
    const [hasViewedFaq, videoDurationMinutes] = await Promise.all([
        session ? hasUserViewed(session.user.id, SUBMIT_CODE_FAQ_SUBJECT) : true,
        fetchVideoDurationMinutes(IDE_ONBOARDING_VIDEO_URL),
    ])
    const isFirstVisit = !hasViewedFaq

    return (
        <PageLayout header={<StudyPageHeader study={result} step={SUBMIT_CODE_STEP} />}>
            <CodeUploadPage
                orgSlug={orgSlug}
                studyId={studyId}
                // study.orgId is the enclave org, so orgName is the Data Partner the code will run
                // against — not the submitting lab. Same source /resubmit reads.
                dataPartnerName={result.orgName}
                isFirstVisit={isFirstVisit}
                videoDurationMinutes={videoDurationMinutes}
                isEditable={isEditable}
                isFusion={result.isFusion}
                nav={codeSubmissionNav(result.status, { orgSlug, studyId })}
            />
        </PageLayout>
    )
}
