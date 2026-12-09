'use client'

import { type FC } from 'react'
import { Divider, Paper, Stack, Title } from '@mantine/core'
import type { LatestJobForStudy } from '@/server/db/queries'
import { useExpandable } from '@/hooks/use-expandable'
import { SubmittedCodeTable } from './submitted-code-table'
import type { FileActivityByName } from './submitted-code-table-view'
import { FILES_CARD_TITLE } from './your-files-table'
import { semanticColor } from '@/theme/tokens'

const MAX_VISIBLE_FILES = 1

interface SubmittedCodeFilesSectionProps {
    jobId: string
    /** Already filtered and ordered by filterAndOrderCodeFiles. */
    files: LatestJobForStudy['files']
    activityByName: FileActivityByName
    dataPartnerName: string
}

export const SubmittedCodeFilesSection: FC<SubmittedCodeFilesSectionProps> = ({
    jobId,
    files,
    activityByName,
    dataPartnerName,
}) => {
    const { expanded, toggle } = useExpandable()

    return (
        <Paper p="xxl" data-testid="submitted-code-files-section">
            <Stack gap="md">
                <Title order={3} fz="lg" c={semanticColor('text.primary')}>
                    {FILES_CARD_TITLE}
                </Title>
                <Divider />
                <SubmittedCodeTable
                    jobId={jobId}
                    files={files}
                    activityByName={activityByName}
                    dataPartnerName={dataPartnerName}
                    maxVisibleFiles={MAX_VISIBLE_FILES}
                    expanded={expanded}
                    onToggleExpand={toggle}
                />
            </Stack>
        </Paper>
    )
}
