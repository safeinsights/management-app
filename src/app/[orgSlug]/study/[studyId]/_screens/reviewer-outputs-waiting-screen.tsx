import { AlertNotFound } from '@/components/errors'
import { PageLayout } from '@/components/page-layout'
import { ProposalStepHeader, REVIEW_OUTPUTS_STEP } from '@/components/study/proposal-step-header'
import { StatusAlert } from '@/components/study/status-alert'
import { StepNavigation } from '@/components/study/step-navigation'
import { StudyPageHeader } from '@/components/study/study-page-header'
import { outputsWaitingBanner } from '@/lib/study-banners'
import { projectStudyState } from '@/lib/study-screen'
import { fusionOutputsDecisions } from '@/server/db/fusion-outputs'
import { latestSubmittedJobForStudy } from '@/server/db/queries'
import { currentDb } from '@/server/request-context'
import { semanticColor } from '@/theme/tokens'
import { Box } from '@mantine/core'
import type { ScreenComponentProps } from './types'

// Fusion studies only. The destination decides on the outputs first, then every source.
export async function ReviewerOutputsWaitingScreen({
    study,
    raw,
    nav,
}: Pick<ScreenComponentProps, 'study' | 'raw' | 'nav'>) {
    const job = await latestSubmittedJobForStudy(study.id)
    if (!job) {
        return <AlertNotFound title="No submission found" message="This study has no submitted code to review." />
    }

    const { outputsReviewTurn, resultsErrored } = projectStudyState(raw)
    const partners = await fusionOutputsDecisions(currentDb(), job.id)
    const { variant, title, body } = outputsWaitingBanner({
        hasDecided: outputsReviewTurn === 'decided',
        resultsErrored,
        researchLab: study.submittingLabName,
        waitingFor: partners.filter((partner) => partner.decision === null).map((partner) => partner.name),
        destination: partners.find((partner) => partner.role === 'destination')?.name ?? study.orgName,
    })

    return (
        <Box bg={semanticColor('surface.page')}>
            <PageLayout header={<StudyPageHeader study={study} step={REVIEW_OUTPUTS_STEP} />}>
                <ProposalStepHeader
                    stepLabel={REVIEW_OUTPUTS_STEP.label}
                    heading={REVIEW_OUTPUTS_STEP.heading}
                    banner={
                        <StatusAlert variant={variant} title={title}>
                            {body}
                        </StatusAlert>
                    }
                />
                <StepNavigation nav={nav} />
            </PageLayout>
        </Box>
    )
}
