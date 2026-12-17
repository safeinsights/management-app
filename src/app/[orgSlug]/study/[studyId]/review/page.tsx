import type { Metadata } from 'next'
import { AlertNotFound } from '@/components/errors'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { projectStudyState } from '@/lib/study-screen'
import { renderReviewerCodeStep, renderStudyScreen } from '../_screens/render-screen'
import { reviewerPageGuard } from './reviewer-page-guard'
import { currentDb } from '@/server/request-context'

export async function generateMetadata(): Promise<Metadata> {
    return { title: 'Study review' }
}

export default async function StudyReviewPage(props: { params: Promise<{ orgSlug: string; studyId: string }> }) {
    const { orgSlug, studyId } = await props.params

    const guard = await reviewerPageGuard(orgSlug, studyId)
    if (!guard.ok) return guard.render
    const { study } = guard

    const raw = await rawStudyStateForStudy(studyId, currentDb(), { sourceOrgId: study.reviewedSourceOrgId })
    if (!raw) return <AlertNotFound title="Study was not found" message="No such study exists" />

    // The outputs of a fusion study are reviewed on the destination's job. A source's job has none, so
    // once it has run its reviewers stay on the code they approved.
    if (study.reviewedSourceOrgId && projectStudyState(raw).hasResults) {
        return renderReviewerCodeStep({ raw, study, orgSlug })
    }

    return renderStudyScreen({
        role: 'reviewer',
        raw,
        study,
        orgSlug,
    })
}
