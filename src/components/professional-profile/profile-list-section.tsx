'use client'

import type { KeyboardEvent, ReactNode } from 'react'
import { ActionIcon, Anchor, Box, Button, Divider, Group, Paper, Stack, Table, Text, Title } from '@mantine/core'
import { PencilSimpleIcon, PlusIcon, TrashIcon } from '@phosphor-icons/react/dist/ssr'
import { semanticColor } from '@/theme/tokens'
import type { ListEntry, ProfileList } from './use-profile-list'

export interface ProfileListColumn<Entry extends ListEntry> {
    header: string
    cell: (entry: Entry) => ReactNode
}

export function LinkCell({ url }: { url: string }) {
    if (!url) return '—'
    return (
        <Anchor href={url} target="_blank" rel="noopener noreferrer">
            {url}
        </Anchor>
    )
}

// Enter in a field would otherwise submit the whole page form.
const commitOnEnter = (onCommit: () => void) => (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return
    event.preventDefault()
    onCommit()
}

interface EntryBoxProps {
    isVisible: boolean
    submitLabel: 'Add' | 'Update'
    itemLabel: string
    isSaving: boolean
    list: ProfileList
    children: ReactNode
}

function EntryBox({ isVisible, submitLabel, itemLabel, isSaving, list, children }: EntryBoxProps) {
    if (!isVisible) return null
    return (
        <Paper
            withBorder
            p="md"
            radius="sm"
            role="group"
            aria-label={`${submitLabel} ${itemLabel}`}
            onKeyDown={isSaving ? undefined : commitOnEnter(list.commit)}
        >
            <Stack gap="md">
                {children}
                <Group justify="flex-end">
                    <Button variant="outline" onClick={list.cancel} disabled={isSaving}>
                        Cancel
                    </Button>
                    <Button onClick={list.commit} disabled={isSaving || list.isOpenBlank}>
                        {submitLabel}
                    </Button>
                </Group>
            </Stack>
        </Paper>
    )
}

interface RowActionsProps {
    isVisible: boolean
    itemLabel: string
    editId: string
    disabled: boolean
    onEdit: () => void
    onDelete: () => void
}

function RowActions({ isVisible, itemLabel, editId, disabled, onEdit, onDelete }: RowActionsProps) {
    if (!isVisible) return null
    return (
        <Table.Td w={100}>
            <Group gap="xs" wrap="nowrap">
                <ActionIcon
                    id={editId}
                    variant="subtle"
                    color="grey"
                    disabled={disabled}
                    onClick={onEdit}
                    aria-label={`Edit ${itemLabel}`}
                >
                    <PencilSimpleIcon />
                </ActionIcon>
                <ActionIcon
                    variant="subtle"
                    color="grey"
                    disabled={disabled}
                    onClick={onDelete}
                    aria-label={`Delete ${itemLabel}`}
                >
                    <TrashIcon weight="fill" />
                </ActionIcon>
            </Group>
        </Table.Td>
    )
}

interface ListTableProps<Entry extends ListEntry> {
    isVisible: boolean
    entries: Entry[]
    columns: ProfileListColumn<Entry>[]
    itemLabel: string
    // Absent in view mode, which has no Actions column.
    list?: ProfileList
    isSaving?: boolean
    renderFields?: (index: number) => ReactNode
}

type ListRowProps<Entry extends ListEntry> = Omit<ListTableProps<Entry>, 'isVisible' | 'entries'> & {
    entry: Entry
    index: number
}

function ListRow<Entry extends ListEntry>({
    entry,
    index,
    columns,
    itemLabel,
    list,
    isSaving = false,
    renderFields,
}: ListRowProps<Entry>) {
    const isOpen = list?.open?.index === index
    // A new entry sits in its box under the table until Add.
    if (isOpen && list.open?.mode === 'new') return null
    if (isOpen && list.open?.mode === 'edit') {
        return (
            <Table.Tr>
                <Table.Td colSpan={columns.length + 1}>
                    <EntryBox isVisible submitLabel="Update" itemLabel={itemLabel} isSaving={isSaving} list={list}>
                        {renderFields?.(index)}
                    </EntryBox>
                </Table.Td>
            </Table.Tr>
        )
    }

    return (
        <Table.Tr>
            {columns.map(({ header, cell }) => (
                <Table.Td key={header}>{cell(entry)}</Table.Td>
            ))}
            <RowActions
                isVisible={Boolean(list)}
                itemLabel={itemLabel}
                editId={list?.editButtonId(index) ?? ''}
                disabled={isSaving || Boolean(list?.isBoxOpen)}
                onEdit={() => list?.edit(index)}
                onDelete={() => list?.remove(index)}
            />
        </Table.Tr>
    )
}

function ActionsHeader({ isVisible }: { isVisible: boolean }) {
    if (!isVisible) return null
    return <Table.Th w={100}>Actions</Table.Th>
}

function ListTable<Entry extends ListEntry>({ isVisible, entries, columns, ...rowProps }: ListTableProps<Entry>) {
    if (!isVisible) return null
    return (
        <Table horizontalSpacing="md" verticalSpacing="sm">
            <Table.Thead>
                <Table.Tr>
                    {columns.map(({ header }) => (
                        <Table.Th key={header}>{header}</Table.Th>
                    ))}
                    <ActionsHeader isVisible={Boolean(rowProps.list)} />
                </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
                {entries.map((entry, index) => (
                    // Rows cannot be reordered, so the position is the row's identity.

                    <ListRow key={index} entry={entry} index={index} columns={columns} {...rowProps} />
                ))}
            </Table.Tbody>
        </Table>
    )
}

function AddAnotherLink({ isVisible, label, list }: { isVisible: boolean; label: string; list: ProfileList }) {
    if (!isVisible) return null
    return (
        <Box>
            <Anchor
                id={list.addLinkId}
                component="button"
                type="button"
                onClick={list.addAnother}
                c={list.isOpenBlank ? semanticColor('text.disabled') : undefined}
                underline={list.isOpenBlank ? 'never' : undefined}
                disabled={list.isOpenBlank}
            >
                <Group gap="xxs" component="span">
                    <PlusIcon aria-hidden />
                    {label}
                </Group>
            </Anchor>
        </Box>
    )
}

function SectionHeading({ title, description }: { title: string; description?: string }) {
    if (!description) return <Title order={3}>{title}</Title>
    return (
        <div>
            <Title order={3}>{title}</Title>
            <Text size="xs" c="dimmed">
                {description}
            </Text>
        </div>
    )
}

interface ProfileListSectionProps<Entry extends ListEntry> {
    title: string
    description?: string
    columns: ProfileListColumn<Entry>[]
    itemLabel: string
    addLabel: string
    list: ProfileList<Entry>
    savedEntries: Entry[]
    isEditing: boolean
    isSaving: boolean
    renderFields: (index: number) => ReactNode
}

function ListView<Entry extends ListEntry>({
    title,
    columns,
    itemLabel,
    savedEntries,
}: ProfileListSectionProps<Entry>) {
    if (savedEntries.length === 0) return null
    return (
        <Stack gap="md">
            <SectionHeading title={title} />
            {/* The closing line doubles as the section divider. */}
            <div>
                <ListTable isVisible entries={savedEntries} columns={columns} itemLabel={itemLabel} />
                <Divider />
            </div>
        </Stack>
    )
}

function ListEditor<Entry extends ListEntry>(props: ProfileListSectionProps<Entry>) {
    const { title, description, columns, itemLabel, addLabel, list, isSaving, renderFields } = props
    const openIndex = list.open?.index ?? 0

    return (
        <Stack gap="md">
            <SectionHeading title={title} description={description} />
            <ListTable
                isVisible={!list.isInline}
                entries={list.entries}
                columns={columns}
                itemLabel={itemLabel}
                list={list}
                isSaving={isSaving}
                renderFields={renderFields}
            />
            {list.isInline ? renderFields(0) : undefined}
            <EntryBox
                isVisible={list.open?.mode === 'new'}
                submitLabel="Add"
                itemLabel={itemLabel}
                isSaving={isSaving}
                list={list}
            >
                {renderFields(openIndex)}
            </EntryBox>
            <AddAnotherLink isVisible={list.canAddAnother && !isSaving} label={addLabel} list={list} />
            <Divider />
        </Stack>
    )
}

export function ProfileListSection<Entry extends ListEntry>(props: ProfileListSectionProps<Entry>) {
    return props.isEditing ? <ListEditor {...props} /> : <ListView {...props} />
}
