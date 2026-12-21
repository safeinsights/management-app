'use client'

import { FC, useState } from 'react'
import { useParams } from 'next/navigation'
import { Stack } from '@mantine/core'
import type { Language } from '@/database/types'
import { useProposal } from '@/contexts/proposal'
import { useSubmissionRedirectListener } from '@/hooks/use-submission-redirect-listener'
import { StudyKickOutProvider } from '@/hooks/use-study-status-on-reconnect'
import { SUBMIT_PROPOSAL_STEP } from '@/components/study/proposal-step-header'
import { DraftProposalFooter } from './footer'
import { ProposalFieldsSection, type MemberOption } from './proposal-fields-section'
import { type ProposalTab } from './proposal-tabs'
import { ExploreDataBanner } from './explore-data-banner'
import { ExploreExampleData } from './explore-example-data'

const PROPOSAL_EDITABLE_STATUSES = ['DRAFT', 'CHANGE-REQUESTED'] as const

interface ProposalFormProps {
    members?: MemberOption[]
    orgName?: string
    /** Every Data Partner that reviews the proposal, as one name. Defaults to orgName. */
    reviewersName?: string
    language: Language
    researcherName?: string
    researcherId?: string
    enclaveOrgSlug?: string
    /**
     * The persisted `study.title`. Step 1 owns it now (OTTER-690), so this page reads it rather
     * than editing it, and passes it down for the reviewer preview.
     */
    studyTitle?: string | null
    /** Whether the viewer is the researcher who created this draft. Gates the Researcher row. */
    isDraftCreator?: boolean
    /** First time this researcher meets the IDE FAQ, which Explore example data shares with Submit code. */
    isFaqFirstVisit?: boolean
    videoDurationMinutes?: number | null
    /** First time this researcher reaches a Step 2 proposal, which is when the link banner shows. */
    isExploreBannerFirstVisit?: boolean
}

// Explore example data mounts on first open and then stays, so its FAQ records a view and its files
// start polling only for a researcher who actually explores.
function useProposalTabs() {
    const [active, setActive] = useState<ProposalTab>('proposal')
    const [hasOpenedExplore, setHasOpenedExplore] = useState(false)

    const onChange = (tab: ProposalTab) => {
        setActive(tab)
        if (tab === 'explore') setHasOpenedExplore(true)
    }

    return { active, onChange, hasOpenedExplore, openExplore: () => onChange('explore') }
}

export const ProposalForm: FC<ProposalFormProps> = ({
    members = [],
    orgName = '',
    reviewersName = orgName,
    language,
    researcherName = '',
    researcherId = '',
    enclaveOrgSlug,
    studyTitle,
    isDraftCreator = false,
    isFaqFirstVisit = false,
    videoDurationMinutes = null,
    isExploreBannerFirstVisit = false,
}) => {
    const { studyId, form, websocketProvider, yjsForm } = useProposal()
    const tabs = useProposalTabs()
    const { orgSlug } = useParams<{ orgSlug: string }>()

    useSubmissionRedirectListener({ orgSlug, studyId, types: ['proposal-submitted'] })

    return (
        <StudyKickOutProvider
            studyId={studyId}
            orgSlug={orgSlug}
            editableStatuses={PROPOSAL_EDITABLE_STATUSES}
            redirectTarget="studySubmitted"
        >
            <Stack gap="xl">
                <ProposalFieldsSection
                    studyId={studyId}
                    form={form}
                    yjsForm={yjsForm}
                    websocketProvider={websocketProvider}
                    step={SUBMIT_PROPOSAL_STEP}
                    orgName={orgName}
                    reviewersName={reviewersName}
                    language={language}
                    members={members}
                    researcherName={researcherName}
                    enclaveOrgSlug={enclaveOrgSlug}
                    isDraftCreator={isDraftCreator}
                    tabs={tabs}
                    banner={
                        <ExploreDataBanner
                            dataPartnerName={orgName}
                            isFirstVisit={isExploreBannerFirstVisit}
                            onExplore={tabs.openExplore}
                        />
                    }
                    explorePanel={
                        <ExploreExampleData
                            isVisible={tabs.hasOpenedExplore}
                            studyId={studyId}
                            dataPartnerName={orgName}
                            isFaqFirstVisit={isFaqFirstVisit}
                            videoDurationMinutes={videoDurationMinutes}
                        />
                    }
                />

                {/* Explore example data has no button bar in the design. */}
                <DraftProposalFooter
                    isVisible={tabs.active === 'proposal'}
                    researcherName={researcherName}
                    researcherId={researcherId}
                    enclaveOrgSlug={enclaveOrgSlug}
                    studyTitle={studyTitle}
                    orgName={reviewersName}
                />
            </Stack>
        </StudyKickOutProvider>
    )
}
