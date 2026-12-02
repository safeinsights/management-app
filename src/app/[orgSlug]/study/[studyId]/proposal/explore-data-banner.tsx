'use client'

import { useState, type FC } from 'react'
import { Anchor, Text } from '@mantine/core'
import { StatusAlert } from '@/components/study/status-alert'
import { useMarkSeenOnce } from '@/hooks/use-mark-seen-once'
import { markExploreDataBannerSeenAction } from '@/server/actions/explore-data-banner.actions'
import { fontWeight, semanticColor } from '@/theme/tokens'

// The design shows the banner once per user, so the first render records it and dismissing it only
// has to last until the page is left.
function useExploreDataBanner(isFirstVisit: boolean) {
    const [isDismissed, setIsDismissed] = useState(false)
    useMarkSeenOnce(isFirstVisit, () => markExploreDataBannerSeenAction())

    return { isVisible: isFirstVisit && !isDismissed, dismiss: () => setIsDismissed(true) }
}

type ExploreDataBannerProps = {
    dataPartnerName: string
    /** True only the first time this researcher reaches a Step 2 proposal, across any study. */
    isFirstVisit: boolean
    onExplore: () => void
}

export const ExploreDataBanner: FC<ExploreDataBannerProps> = ({ dataPartnerName, isFirstVisit, onExplore }) => {
    const { isVisible, dismiss } = useExploreDataBanner(isFirstVisit)
    if (!isVisible) return null

    return (
        <StatusAlert variant="informative" onClose={dismiss}>
            Use{' '}
            <Text span inherit fw={fontWeight.semibold}>
                {dataPartnerName}
            </Text>
            {`'s example data to check whether the full dataset includes what the research question needs. Develop and test code here before submitting the proposal. `}
            <Anchor
                component="button"
                type="button"
                inherit
                fw={fontWeight.semibold}
                c={semanticColor('link.default')}
                onClick={onExplore}
            >
                Explore example data
            </Anchor>
        </StatusAlert>
    )
}
