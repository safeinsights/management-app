'use client'

import type { ReactNode } from 'react'
import type { Route } from 'next'
import type { LinkProps as NextLinkProps } from 'next/link'
import { Divider, Group, Paper, Stack, Table, TableTbody, Text, Title } from '@mantine/core'
import { ErrorAlert } from '@/components/errors'
import { RefresherSlot } from '@/components/refresher'
import { TableHeader, tableMinWidth, type ColumnDef } from './columns'
import { EmptyState } from './empty-state'
import { NewStudyButton } from './new-study-button'
import type { RowModel } from './row-model'
import type { ColumnId, SortState } from './sort'
import { StudyRowView, type DeleteDraftComponent } from './study-row-view'
import type { Audience } from './types'

// Presentational: the container builds the row models and owns the sort state.
export type StudiesTableViewProps = {
    rows: RowModel[]
    columns: ColumnDef[]
    sort: SortState
    onSort: (column: ColumnId) => void
    audience: Audience
    title?: string
    description?: string
    showDescription?: boolean
    newStudyHref?: Route
    isNewStudyPending?: boolean
    onNewStudyNavigate?: NextLinkProps<Route>['onNavigate']
    refresher?: ReactNode
    isError?: boolean
    errorMessage?: string
    paperWrapper?: boolean
    DeleteDraft?: DeleteDraftComponent
}

type StudiesTableBodyProps = Pick<
    StudiesTableViewProps,
    'rows' | 'columns' | 'sort' | 'onSort' | 'audience' | 'isError' | 'errorMessage' | 'DeleteDraft'
> & { isEmptyStateLinkDisabled: boolean }

function StudiesTableBody({
    rows,
    columns,
    sort,
    onSort,
    audience,
    isError,
    errorMessage,
    DeleteDraft,
    isEmptyStateLinkDisabled,
}: StudiesTableBodyProps) {
    if (isError) {
        return <ErrorAlert error={`Failed to load studies: ${errorMessage}`} />
    }

    // The header stays when there are no rows; the empty state sits under it (Figma 3531-6217).
    return (
        <>
            <Table
                layout="fixed"
                verticalSpacing="md"
                horizontalSpacing="md"
                highlightOnHover
                stickyHeader
                miw={tableMinWidth(columns)}
            >
                <TableHeader columns={columns} sort={sort} onSort={onSort} />
                <TableTbody>
                    {rows.map((row) => (
                        <StudyRowView key={row.id} row={row} columns={columns} DeleteDraft={DeleteDraft} />
                    ))}
                </TableTbody>
            </Table>
            <EmptyState audience={audience} isVisible={rows.length === 0} isLinkDisabled={isEmptyStateLinkDisabled} />
        </>
    )
}

export function StudiesTableView({
    title,
    description,
    showDescription = false,
    newStudyHref,
    isNewStudyPending = false,
    onNewStudyNavigate,
    refresher,
    isError = false,
    errorMessage = '',
    paperWrapper = false,
    ...table
}: StudiesTableViewProps) {
    const content = (
        <Stack>
            <Group justify="space-between" align="center">
                {title && <Title order={3}>{title}</Title>}
                <NewStudyButton
                    href={newStudyHref}
                    isPending={isNewStudyPending}
                    onNavigate={onNewStudyNavigate}
                    isVisible={!!newStudyHref}
                />
            </Group>
            <Divider />
            {description && showDescription && <Text>{description}</Text>}
            <RefresherSlot>{refresher}</RefresherSlot>
            <StudiesTableBody
                {...table}
                isError={isError}
                errorMessage={errorMessage}
                isEmptyStateLinkDisabled={isNewStudyPending}
            />
        </Stack>
    )

    if (paperWrapper) {
        return (
            <Paper shadow="xs" px="lg" py="xxl">
                {content}
            </Paper>
        )
    }

    return content
}
