'use client'

import type { FC, ReactNode } from 'react'
import { Tabs } from '@mantine/core'
import { fontWeight, semanticColor } from '@/theme/tokens'
import classes from './proposal-tabs.module.css'

export type ProposalTab = 'proposal' | 'explore'

export type ProposalTabState = {
    active: ProposalTab
    onChange: (tab: ProposalTab) => void
}

const isProposalTab = (value: string | null): value is ProposalTab => value === 'proposal' || value === 'explore'

const handleTabChange = (tabs: ProposalTabState) => (value: string | null) => {
    if (isProposalTab(value)) tabs.onChange(value)
}

const ProposalTabLabel: FC<{ value: ProposalTab; isActive: boolean; children: ReactNode }> = ({
    value,
    isActive,
    children,
}) => (
    <Tabs.Tab
        value={value}
        px="md"
        py="sm"
        fz="sm"
        fw={fontWeight.bold}
        lh="var(--si-line-height-tight)"
        c={semanticColor(isActive ? 'brand.default' : 'text.secondary')}
    >
        {children}
    </Tabs.Tab>
)

type ProposalTabsProps = {
    /** Absent on Edit proposal, which has no Explore example data tab: the content renders alone. */
    tabs?: ProposalTabState
    explorePanel?: ReactNode
    children: ReactNode
}

// Both panels stay mounted once rendered, so the proposal's collaborative editors keep their
// connections while the researcher explores.
export const ProposalTabs: FC<ProposalTabsProps> = ({ tabs, explorePanel, children }) => {
    if (!tabs) return children

    return (
        <Tabs
            value={tabs.active}
            onChange={handleTabChange(tabs)}
            color={semanticColor('brand.default')}
            classNames={{ list: classes.list }}
            mt="lg"
        >
            <Tabs.List>
                <ProposalTabLabel value="proposal" isActive={tabs.active === 'proposal'}>
                    Study proposal
                </ProposalTabLabel>
                <ProposalTabLabel value="explore" isActive={tabs.active === 'explore'}>
                    Explore example data
                </ProposalTabLabel>
            </Tabs.List>
            <Tabs.Panel value="proposal" pt="lg">
                {children}
            </Tabs.Panel>
            <Tabs.Panel value="explore" pt="lg">
                {explorePanel}
            </Tabs.Panel>
        </Tabs>
    )
}
