'use client'

import { type FC } from 'react'
import { legalDocumentTypeLabels } from '@/schema/legal-document'
import { Badge, HoverCard, Text, UnstyledButton } from '@mantine/core'
import { semanticColor } from '@/theme/tokens'

const LABEL = 'Test study'
export const TEST_STUDY_NOTE = `This is a test study. It does not require a ${legalDocumentTypeLabels.SLA}.`

export const TestStudyLabel: FC<{ isVisible: boolean }> = ({ isVisible }) => {
    if (!isVisible) return null

    return (
        <HoverCard width={280} withArrow shadow="md" position="bottom-start">
            <HoverCard.Target>
                <UnstyledButton display="inline-flex">
                    <Badge component="span" variant="outline" color="grey" fz="var(--si-font-size-10)">
                        {LABEL}
                    </Badge>
                </UnstyledButton>
            </HoverCard.Target>
            <HoverCard.Dropdown>
                <Text size="sm">{TEST_STUDY_NOTE}</Text>
            </HoverCard.Dropdown>
        </HoverCard>
    )
}

const TestStudyCell: FC = () => {
    return (
        <Text size="sm" c={semanticColor('text.secondary')}>
            {LABEL}
        </Text>
    )
}

// A test study has no agreement, so it never carries a date. Shared by the two tables that list one.
export const testStudyDateCell = (row: { isTestStudy: boolean }) => (row.isTestStudy ? <TestStudyCell /> : null)
