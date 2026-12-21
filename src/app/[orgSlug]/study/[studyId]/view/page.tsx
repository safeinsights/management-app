import type { Metadata } from 'next'
import { Routes } from '@/lib/routes'
import { getStudyAction } from '@/server/actions/study.actions'
import { notFound } from 'next/navigation'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { renderStudyScreen } from '../_screens/render-screen'
import { researcherPageGuard } from '../researcher-page-guard'
import { currentDb } from '@/server/request-context'
import { researcherFacingSource } from '@/server/fusion/code'

export const metadata: Metadata = { title: 'Study details' }

export default async function StudyView(props: { params: Promise<{ studyId: string; orgSlug: string }> }) {
    const { studyId, orgSlug } = await props.params

    const guard = await researcherPageGuard(await getStudyAction({ studyId }), orgSlug, studyId, Routes.studyView)
    if (!guard.ok) return guard.render
    const { study } = guard

    const source = await researcherFacingSource(currentDb(), studyId)
    const rawStudyState = await rawStudyStateForStudy(studyId, currentDb(), { sourceOrgId: source?.orgId })
    if (!rawStudyState) notFound()

    return renderStudyScreen({
        role: 'researcher',
        raw: rawStudyState,
        study,
        orgSlug,
        source,
    })
}
