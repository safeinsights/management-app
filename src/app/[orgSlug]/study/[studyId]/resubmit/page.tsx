import type { Metadata } from 'next'
import { semanticColor } from '@/theme/tokens'
import { Box } from '@mantine/core'
import { notFound, redirect } from 'next/navigation'
import { StudyPageHeader } from '@/components/study/study-page-header'
import { EDIT_CODE_STEP } from '@/components/study/proposal-step-header'
import { codeResubmissionNav, projectStudyState } from '@/lib/study-screen'
import { fetchCodeEnvForStudyIdOrNull, upcomingCodeResubmissionNoteVersion } from '@/server/db/queries'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { resubmittableCode } from '@/server/study-code-gate'
import { getCodeReviewFeedbackAction } from '@/server/actions/review-feedback.actions'
import { getStudyAction } from '@/server/actions/study.actions'
import { EditCodeResubmitProvider } from '@/contexts/edit-code-resubmit'
import { listNames } from '@/lib/utils'
import { EditStudyCodeView, type FeedbackThread } from './edit-study-code-view'
import { researcherPageGuard } from '../researcher-page-guard'
import { currentDb } from '@/server/request-context'
import { Routes } from '@/lib/routes'
import { PageLayout } from '@/components/page-layout'

export const metadata: Metadata = { title: EDIT_CODE_STEP.heading }

type ResubmittedSide = { sourceOrgId: string | null; slug: string; name: string }

// Null when any side's feedback cannot be read, as the page must not hide what was asked for.
async function loadFeedbackThreads(
    studyId: string,
    sides: ResubmittedSide[],
    isFusion: boolean,
): Promise<FeedbackThread[] | null> {
    const threads: FeedbackThread[] = []
    for (const { sourceOrgId, slug, name } of sides) {
        const entries = await getCodeReviewFeedbackAction({ studyId, sourceOrgId })
        if ('error' in entries) return null
        threads.push({ orgSlug: slug, title: isFusion ? `Feedback and notes from ${name}` : undefined, entries })
    }
    return threads
}

export default async function ResubmitStudyCodePage(props: { params: Promise<{ studyId: string; orgSlug: string }> }) {
    const { studyId, orgSlug } = await props.params
    const guard = await researcherPageGuard(await getStudyAction({ studyId }), orgSlug, studyId, Routes.studyResubmit)
    if (!guard.ok) return guard.render
    const { study } = guard

    if (!study.submittedByOrgSlug || study.title === null) return notFound()

    // The same predicate the autosave and resubmit actions gate on, so the page never renders a
    // state those actions would reject.
    const raw = await rawStudyStateForStudy(studyId, currentDb())
    if (!raw) return notFound()
    const state = projectStudyState(raw)
    // OTTER-949: Back after resubmitting, or a stale link, lands here once the round is closed.
    const { ownCode, sources } = await resubmittableCode(currentDb(), studyId)
    if (!ownCode && sources.length === 0) redirect(Routes.studyView({ orgSlug, studyId }))
    const nav = codeResubmissionNav(state, { orgSlug, studyId })

    const sides: ResubmittedSide[] = [
        ...(ownCode ? [{ sourceOrgId: null, slug: study.orgSlug, name: study.orgName }] : []),
        ...sources.map(({ orgId, slug, name }) => ({ sourceOrgId: orgId, slug, name })),
    ]
    const feedbackThreads = await loadFeedbackThreads(studyId, sides, study.isFusion)
    if (!feedbackThreads) return notFound()

    const studyHasCodeEnv = (await fetchCodeEnvForStudyIdOrNull(studyId, currentDb())) != null
    const noteVersion = await upcomingCodeResubmissionNoteVersion(studyId)

    return (
        <Box bg={semanticColor('surface.page')}>
            <PageLayout header={<StudyPageHeader study={study} step={EDIT_CODE_STEP} />}>
                <EditCodeResubmitProvider
                    studyId={studyId}
                    orgName={listNames(sides.map((side) => side.name))}
                    initialNote={study.codeResubmissionNoteDraft ?? ''}
                >
                    <EditStudyCodeView
                        studyId={studyId}
                        orgName={study.orgName}
                        feedbackThreads={feedbackThreads}
                        includesOwnCode={ownCode}
                        sourceSlugs={sources.map((source) => source.slug)}
                        studyHasCodeEnv={studyHasCodeEnv}
                        noteVersion={noteVersion}
                        previousStep={nav.back}
                        viewOutputs={nav.secondary}
                    />
                </EditCodeResubmitProvider>
            </PageLayout>
        </Box>
    )
}
