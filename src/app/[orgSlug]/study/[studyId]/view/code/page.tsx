import type { Metadata } from 'next'
import { Routes } from '@/lib/routes'
import { getStudyAction } from '@/server/actions/study.actions'
import { notFound } from 'next/navigation'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { renderResearcherCodeStep } from '../../_screens/render-screen'
import { researcherPageGuard } from '../../researcher-page-guard'
import { currentDb } from '@/server/request-context'
import { researcherFacingSource } from '@/server/fusion/code'

export const metadata: Metadata = { title: 'Study code' }

// renderResearcherCodeStep 404s if the study has not reached the code stage.
export default async function StudyViewCode(props: { params: Promise<{ studyId: string; orgSlug: string }> }) {
    const { studyId, orgSlug } = await props.params

    const guard = await researcherPageGuard(await getStudyAction({ studyId }), orgSlug, studyId, Routes.studyViewCode)
    if (!guard.ok) return guard.render
    const { study } = guard

    const source = await researcherFacingSource(currentDb(), studyId)
    const rawStudyState = await rawStudyStateForStudy(studyId, currentDb(), { sourceOrgId: source?.orgId })
    if (!rawStudyState) notFound()

    return renderResearcherCodeStep({
        raw: rawStudyState,
        study,
        orgSlug,
        source,
    })
}
