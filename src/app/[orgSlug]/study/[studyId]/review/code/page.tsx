import type { Metadata } from 'next'
import { AlertNotFound } from '@/components/errors'
import { Routes } from '@/lib/routes'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { renderReviewerCodeStep } from '../../_screens/render-screen'
import { reviewerPageGuard } from '../reviewer-page-guard'
import { currentDb } from '@/server/request-context'

export async function generateMetadata(): Promise<Metadata> {
    return { title: 'Review study code' }
}

// Uses the shared reviewerPageGuard so a non-reviewer is handled exactly as on /review.
export default async function StudyReviewCodePage(props: { params: Promise<{ orgSlug: string; studyId: string }> }) {
    const { orgSlug, studyId } = await props.params

    const guard = await reviewerPageGuard(orgSlug, studyId, Routes.studyReviewCode)
    if (!guard.ok) return guard.render
    const { study } = guard

    const raw = await rawStudyStateForStudy(studyId, currentDb(), { sourceOrgId: study.reviewedSourceOrgId })
    if (!raw) return <AlertNotFound title="Study was not found" message="No such study exists" />

    return renderReviewerCodeStep({
        raw,
        study,
        orgSlug,
    })
}
