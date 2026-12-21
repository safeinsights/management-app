import type { Metadata } from 'next'
import { getStudyAction } from '@/server/actions/study.actions'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { Routes, StudyNavSearchParams } from '@/lib/routes'
import { AlertNotFound } from '@/components/errors'
import { isSubmittedStudy } from '@/schema/study'
import { renderScreenById } from '../_screens/render-screen'
import { researcherPageGuard } from '../researcher-page-guard'
import { currentDb } from '@/server/request-context'
import { researcherFacingSource } from '@/server/fusion/code'
import { SUBMIT_PROPOSAL_STEP } from '@/components/study/proposal-step-header'

export const metadata: Metadata = { title: SUBMIT_PROPOSAL_STEP.heading }

// The proposal-status page whatever the study has done since: it is the anchor every code-phase
// "Previous step" walks back to, so the screen is pinned rather than resolved (resolveScreen would
// forward-jump to a code screen for the same state).
export default async function StudySubmittedRoute(props: {
    params: Promise<{ studyId: string; orgSlug: string }>
    searchParams: Promise<{ from?: string }>
}) {
    const { studyId, orgSlug } = await props.params
    const { from } = StudyNavSearchParams.parse(await props.searchParams)

    const guard = await researcherPageGuard(await getStudyAction({ studyId }), orgSlug, studyId, (params) =>
        Routes.studySubmitted({ ...params, from }),
    )
    if (!guard.ok) return guard.render
    const { study } = guard

    if (!isSubmittedStudy(study)) {
        return <AlertNotFound title="Study was not found" message="This study has not been submitted yet" />
    }

    const source = await researcherFacingSource(currentDb(), studyId)
    const raw = await rawStudyStateForStudy(studyId, currentDb(), { sourceOrgId: source?.orgId })
    if (!raw) {
        return <AlertNotFound title="Study was not found" message="No such study exists" />
    }

    return renderScreenById({ screen: 'proposal-feedback' }, { role: 'researcher', raw, study, orgSlug, from })
}
