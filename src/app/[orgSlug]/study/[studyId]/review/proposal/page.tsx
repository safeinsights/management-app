import type { Metadata } from 'next'
import { AlertNotFound } from '@/components/errors'
import { Routes } from '@/lib/routes'
import { proposalReviewDecision } from '@/lib/review-decision'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { renderScreenById, renderStudyScreen } from '../../_screens/render-screen'
import { reviewerPageGuard } from '../reviewer-page-guard'
import { currentDb } from '@/server/request-context'

export async function generateMetadata(): Promise<Metadata> {
    return { title: 'Review proposal' }
}

// Shows the decided proposal even when the canonical /review screen is code-stage.
export default async function ReviewProposalPage(props: { params: Promise<{ orgSlug: string; studyId: string }> }) {
    const { orgSlug, studyId } = await props.params

    const guard = await reviewerPageGuard(orgSlug, studyId, Routes.studyReviewProposal)
    if (!guard.ok) return guard.render
    const { study } = guard

    const raw = await rawStudyStateForStudy(studyId, currentDb(), { sourceOrgId: study.reviewedSourceOrgId })
    if (!raw) return <AlertNotFound title="Study was not found" message="No such study exists" />

    if (!proposalReviewDecision(study)) {
        return renderStudyScreen({
            role: 'reviewer',
            raw,
            study,
            orgSlug,
        })
    }

    return renderScreenById({ screen: 'reviewer-proposal-feedback' }, { role: 'reviewer', study, raw, orgSlug })
}
