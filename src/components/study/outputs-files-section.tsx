'use client'

import { FC, useEffect, useRef } from 'react'
import { Button, Divider, Group, Paper, Stack, Table, Text } from '@mantine/core'
import { DownloadSimpleIcon } from '@phosphor-icons/react/dist/ssr'
import { OutputsFileRow, type OutputFileRowData } from './outputs-file-row'
import { isScrollPositionHeld } from '@/lib/scroll-hold'
import { fontWeight, semanticColor } from '@/theme/tokens'

// With one file the row's own download icon already does the job.
const DOWNLOAD_ALL_MIN_FILES = 2

const COLUMN_WIDTHS = {
    lastActivity: 480,
    actions: 100,
} as const

// The two pinned columns plus a readable file name, below which the container scrolls instead.
const TABLE_MIN_WIDTH = COLUMN_WIDTHS.lastActivity + COLUMN_WIDTHS.actions + 240

type DownloadAllButtonProps = {
    isVisible: boolean
    isPreparing: boolean
    onClick: () => void
}

const DownloadAllButton: FC<DownloadAllButtonProps> = ({ isVisible, isPreparing, onClick }) => {
    // Null rather than CSS-hidden, so the button leaves the tab order entirely.
    if (!isVisible) return null

    return (
        <Button
            variant="subtle"
            onClick={onClick}
            loading={isPreparing}
            // Decorative: the button already has a visible label, unlike the per-row icon.
            rightSection={<DownloadSimpleIcon size={16} aria-hidden="true" />}
            data-testid="outputs-download-all"
        >
            Download all
        </Button>
    )
}

// Where a key form gives way to this table, focus would otherwise drop to the top of the page. The
// title rather than the table: it says what arrived, with one file or many. While an open history
// row is held in place, focus must not scroll it away.
function useFocusTitle(enabled: boolean) {
    const titleRef = useRef<HTMLParagraphElement>(null)
    useEffect(() => {
        if (enabled) titleRef.current?.focus({ preventScroll: isScrollPositionHeld() })
    }, [enabled])
    return titleRef
}

type OutputsFilesSectionProps = {
    rows: OutputFileRowData[]
    isPreparingZip: boolean
    onView: (row: OutputFileRowData) => void
    onDownload: (row: OutputFileRowData) => void
    onDownloadAll: () => void
    /** Embedded sits inside a code run card or history row, which already draws the card and divider. */
    variant?: 'card' | 'embedded'
    /** Set where this section replaces a key form the user just submitted. */
    autoFocusTitle?: boolean
}

export const OutputsFilesSection: FC<OutputsFilesSectionProps> = ({
    rows,
    isPreparingZip,
    onView,
    onDownload,
    onDownloadAll,
    variant = 'card',
    autoFocusTitle = false,
}) => {
    const titleRef = useFocusTitle(autoFocusTitle)
    const isEmbedded = variant === 'embedded'
    const fileRows = rows.map((row) => (
        <OutputsFileRow key={row.key} row={row} onView={onView} onDownload={onDownload} />
    ))

    return (
        <Paper p={isEmbedded ? 0 : 'xxl'} data-testid={isEmbedded ? 'code-run-outputs' : 'outputs-files-section'}>
            <Stack gap="lg">
                <Group justify="space-between" align="center">
                    <Text
                        ref={titleRef}
                        tabIndex={autoFocusTitle ? -1 : undefined}
                        fz={isEmbedded ? 'lg' : 'xl'}
                        fw={fontWeight.bold}
                        c={semanticColor('text.primary')}
                    >
                        Output files
                    </Text>
                    <DownloadAllButton
                        isVisible={rows.length >= DOWNLOAD_ALL_MIN_FILES}
                        isPreparing={isPreparingZip}
                        onClick={onDownloadAll}
                    />
                </Group>
                {isEmbedded ? undefined : <Divider />}
                {/* File names, actor names and timestamps are all unbounded; without this the
                    Actions column is the first thing pushed off a narrow viewport. */}
                <Table.ScrollContainer minWidth={TABLE_MIN_WIDTH}>
                    {/* Fixed layout, so a "Last activity" cell that fills in cannot resize the columns (OTTER-758). */}
                    <Table verticalSpacing="md" layout="fixed" w="100%" data-testid="outputs-files-table">
                        <Table.Thead bg={semanticColor('surface.page')}>
                            <Table.Tr>
                                <Table.Th scope="col">File name</Table.Th>
                                <Table.Th scope="col" w={COLUMN_WIDTHS.lastActivity}>
                                    Last activity
                                </Table.Th>
                                <Table.Th scope="col" w={COLUMN_WIDTHS.actions} ta="right">
                                    Actions
                                </Table.Th>
                            </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>{fileRows}</Table.Tbody>
                    </Table>
                </Table.ScrollContainer>
            </Stack>
        </Paper>
    )
}
