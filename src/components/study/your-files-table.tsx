'use client'

import { useState, type FC } from 'react'
import { useHover } from '@mantine/hooks'
import {
    ActionIcon,
    Anchor,
    Badge,
    Divider,
    Group,
    HoverCard,
    Table,
    Text,
    Tooltip,
    UnstyledButton,
} from '@mantine/core'
import { DownloadSimpleIcon, InfoIcon, PencilSimpleIcon, StarIcon, TrashIcon } from '@phosphor-icons/react/dist/ssr'
import type { WorkspaceFileActivitySummary, WorkspaceFileInfo } from '@/hooks/use-workspace-files'
import { LocalDateTime } from '@/components/local-date-time'
import { DATE_TIME_FORMAT } from '@/lib/dates'
import { SubmitConfirmationModal } from '@/components/modals/submit-confirmation-modal'
import { MainFileTemplateCopy } from './main-file-template-copy'
import { fontWeight, semanticColor } from '@/theme/tokens'

export const FILES_CARD_TITLE = 'Files'

/** Ellipsis past this many characters; the full name goes in the hover tooltip. */
const FILE_NAME_MAX_CHARS = 50

const MAIN_FILE_HOVER_CARD =
    'It is the file that runs first in the secure enclave. It can call other files in your study. Select your main file before submitting.'

const NO_ACTIVITY = 'No activity yet'

const ACTION_LABELS: Record<WorkspaceFileActivitySummary['action'], string> = {
    UPLOADED: 'Uploaded',
    EDITED_IN_IDE: 'Edited in IDE',
}

/** `{researcherName} · {action} · {MMM DD, YYYY}, {hh:mm am/pm}` per the card. */
const formatActivity = (activity: WorkspaceFileActivitySummary) => (
    <>
        {activity.actorName} · {ACTION_LABELS[activity.action]}
        <LocalDateTime value={activity.createdAt} format={DATE_TIME_FORMAT} prefix=" · " />
    </>
)

const LastActivityCell: FC<{ activity: WorkspaceFileActivitySummary | null | undefined }> = ({ activity }) => (
    <Text size="sm" c={semanticColor('text.secondary')}>
        {activity ? formatActivity(activity) : NO_ACTIVITY}
    </Text>
)

const TOOLTIPS = {
    setMain: 'Set as main file',
    edit: 'Edit file in IDE',
    download: 'Download file',
    delete: 'Delete file',
    deleteMain: 'Main file cannot be deleted. Set another file as main first.',
} as const

const editLockedTooltip = (ideOwnerName: string | null) =>
    `Only ${ideOwnerName ?? 'the assigned researcher'} can edit this study files in the IDE`

const COLUMN_WIDTHS = {
    mainFile: 108,
    fileName: 220,
    lastActivity: 180,
    actions: 140,
} as const

// The submitted-code table has no size or mtime for a job's files, only these two.
type TableFile = Pick<WorkspaceFileInfo, 'name' | 'lastActivity'>

const truncateFileName = (name: string) =>
    name.length > FILE_NAME_MAX_CHARS ? `${name.slice(0, FILE_NAME_MAX_CHARS)}…` : name

const MainFileColumnHeader: FC = () => (
    <Group gap="xxs" wrap="nowrap" align="center">
        <Text component="span" inherit>
            Main file
        </Text>
        <HoverCard width={280} withArrow shadow="md" position="top">
            <HoverCard.Target>
                <UnstyledButton display="inline-flex" aria-label="Main file info">
                    <InfoIcon size={14} weight="fill" color={semanticColor('icon.light')} aria-hidden />
                </UnstyledButton>
            </HoverCard.Target>
            <HoverCard.Dropdown>
                <Text size="sm">{MAIN_FILE_HOVER_CARD}</Text>
            </HoverCard.Dropdown>
        </HoverCard>
    </Group>
)

const MainFileHeaderCell: FC<{ isVisible: boolean }> = ({ isVisible }) => {
    if (!isVisible) return null

    return (
        <Table.Th w={COLUMN_WIDTHS.mainFile} pl="md">
            <MainFileColumnHeader />
        </Table.Th>
    )
}

type MainFileStarProps = {
    fileName: string
    isMain: boolean
    isEditable: boolean
    onSelect: (fileName: string) => void
}

// Greyed rather than hidden: view-only still shows which file is main.
const starColor = (isEditable: boolean) => semanticColor(isEditable ? 'surface.selected' : 'surface.disabled.medium')

// No "Set as main file" tooltip on a view-only star: it would invite an action the user cannot take.
const MainFileStar: FC<MainFileStarProps> = ({ fileName, isMain, isEditable, onSelect }) => (
    <Tooltip label={TOOLTIPS.setMain} withArrow disabled={!isEditable}>
        <UnstyledButton
            // A radio rather than a toggle: exactly one file is main, and unstarring the current
            // one is not a state the page has.
            role="radio"
            aria-checked={isMain}
            aria-label={isMain ? `${fileName} is the main file` : `Set ${fileName} as main file`}
            disabled={!isEditable}
            onClick={() => onSelect(fileName)}
            display="inline-flex"
        >
            <StarIcon size={20} weight={isMain ? 'fill' : 'regular'} color={starColor(isEditable)} />
        </UnstyledButton>
    </Tooltip>
)

const MainFileStarCell: FC<MainFileStarProps & { isVisible: boolean }> = ({ isVisible, ...star }) => {
    if (!isVisible) return null

    return (
        <Table.Td ta="center">
            <MainFileStar {...star} />
        </Table.Td>
    )
}

/**
 * Marks the Data Partner's starter file. Shown only while the template is untouched — the hook
 * drops a file from templateFileNames once it has been edited or replaced.
 */
const TemplateBadge: FC<{ isVisible: boolean; dataPartnerName: string }> = ({ isVisible, dataPartnerName }) => {
    if (!isVisible) return null

    return (
        <HoverCard width={340} withArrow shadow="md" position="bottom-start">
            <HoverCard.Target>
                <UnstyledButton display="inline-flex">
                    <Badge component="span" variant="light" color="grey">
                        Template
                    </Badge>
                </UnstyledButton>
            </HoverCard.Target>
            <HoverCard.Dropdown>
                <Text size="sm">
                    <MainFileTemplateCopy dataPartnerName={dataPartnerName} />
                </Text>
            </HoverCard.Dropdown>
        </HoverCard>
    )
}

type FileNameCellProps = {
    fileName: string
    isTemplate: boolean
    dataPartnerName: string
    isRowHovered: boolean
    onView: (fileName: string) => void
}

const FileNameCell: FC<FileNameCellProps> = ({ fileName, isTemplate, dataPartnerName, isRowHovered, onView }) => (
    <Group gap="xs" wrap="nowrap">
        <Tooltip label={fileName} withArrow disabled={fileName.length <= FILE_NAME_MAX_CHARS}>
            <Anchor
                component="button"
                type="button"
                underline={isRowHovered ? 'always' : 'hover'}
                c={semanticColor('text.primary')}
                inherit
                aria-label={`View ${fileName}`}
                onClick={() => onView(fileName)}
            >
                {truncateFileName(fileName)}
            </Anchor>
        </Tooltip>
        <TemplateBadge isVisible={isTemplate} dataPartnerName={dataPartnerName} />
    </Group>
)

type FileActionsProps = {
    fileName: string
    isMain: boolean
    isEditable: boolean
    canEditInIde: boolean
    ideOwnerName: string | null
    onEdit: (fileName: string) => void
    onDownload: (fileName: string) => void
    onDelete: (fileName: string) => void
}

const enabledIconColor = (isEnabled: boolean) => (isEnabled ? semanticColor('icon.light') : undefined)

const FileActions: FC<FileActionsProps> = ({
    fileName,
    isMain,
    isEditable,
    canEditInIde,
    ideOwnerName,
    onEdit,
    onDownload,
    onDelete,
}) => (
    <Group gap="xs" justify="center" wrap="nowrap">
        {/* Transparent so none of these glyphs sit on a tile, including on hover. */}
        {/* Two reasons the pencil goes dead, and they need different tooltips: the page is
            view-only, or another researcher holds the IDE. */}
        <Tooltip label={canEditInIde ? TOOLTIPS.edit : editLockedTooltip(ideOwnerName)} withArrow multiline maw={240}>
            <ActionIcon
                variant="transparent"
                color="grey"
                disabled={!isEditable || !canEditInIde}
                aria-label={`Edit ${fileName} in IDE`}
                onClick={() => onEdit(fileName)}
            >
                <PencilSimpleIcon size={20} weight="bold" color={enabledIconColor(isEditable && canEditInIde)} />
            </ActionIcon>
        </Tooltip>
        <Tooltip label={TOOLTIPS.download} withArrow>
            <ActionIcon
                variant="transparent"
                color="grey"
                aria-label={`Download ${fileName}`}
                onClick={() => onDownload(fileName)}
            >
                <DownloadSimpleIcon size={20} weight="bold" color={semanticColor('icon.light')} />
            </ActionIcon>
        </Tooltip>
        {/* Wrapped so the tooltip still fires while the control is disabled, which is the whole
            point of the main-file case. */}
        <Tooltip label={isMain ? TOOLTIPS.deleteMain : TOOLTIPS.delete} withArrow multiline maw={240}>
            <ActionIcon
                variant="transparent"
                color="grey"
                disabled={isMain || !isEditable}
                aria-label={`Delete ${fileName}`}
                onClick={() => onDelete(fileName)}
            >
                <TrashIcon size={20} weight="fill" color={enabledIconColor(!isMain && isEditable)} />
            </ActionIcon>
        </Tooltip>
    </Group>
)

type FileRowProps = {
    file: TableFile
    isMain: boolean
    hasMainFileColumn: boolean
    isTemplate: boolean
    dataPartnerName: string
    isEditable: boolean
    canEditInIde: boolean
    ideOwnerName: string | null
    onSelectMain: (fileName: string) => void
    onView: (fileName: string) => void
    onEdit: (fileName: string) => void
    onDownload: (fileName: string) => void
    onDelete: (fileName: string) => void
}

const FileRow: FC<FileRowProps> = ({
    file,
    isMain,
    hasMainFileColumn,
    isTemplate,
    dataPartnerName,
    isEditable,
    canEditInIde,
    ideOwnerName,
    onSelectMain,
    onView,
    onEdit,
    onDownload,
    onDelete,
}) => {
    // The design underlines the file name while anywhere on its row is hovered.
    const { hovered, ref } = useHover<HTMLTableRowElement>()
    return (
        <Table.Tr ref={ref}>
            <MainFileStarCell
                isVisible={hasMainFileColumn}
                fileName={file.name}
                isMain={isMain}
                isEditable={isEditable}
                onSelect={onSelectMain}
            />
            <Table.Td>
                <FileNameCell
                    fileName={file.name}
                    isTemplate={isTemplate}
                    dataPartnerName={dataPartnerName}
                    isRowHovered={hovered}
                    onView={onView}
                />
            </Table.Td>
            <Table.Td>
                <LastActivityCell activity={file.lastActivity} />
            </Table.Td>
            <Table.Td>
                <FileActions
                    fileName={file.name}
                    isMain={isMain}
                    isEditable={isEditable}
                    canEditInIde={canEditInIde}
                    ideOwnerName={ideOwnerName}
                    onEdit={onEdit}
                    onDownload={onDownload}
                    onDelete={onDelete}
                />
            </Table.Td>
        </Table.Tr>
    )
}

const DeleteFileBody: FC<{ fileName: string }> = ({ fileName }) => (
    <>
        <Text span inherit fw={fontWeight.semibold}>
            {fileName}
        </Text>{' '}
        will be permanently removed from your study and cannot be recovered.
    </>
)

// The stars make the rows one radio group; without them the rows are a plain table body.
const mainFileGroupProps = (hasMainFileColumn: boolean) =>
    hasMainFileColumn ? ({ role: 'radiogroup', 'aria-label': 'Main file' } as const) : {}

type YourFilesTableProps = {
    files: TableFile[]
    mainFile: string
    templateFileNames?: string[]
    dataPartnerName: string
    isEditable?: boolean
    canEditInIde?: boolean
    ideOwnerName?: string | null
    onSelectMain: (fileName: string) => void
    onView: (fileName: string) => void
    onEdit: (fileName: string) => void
    onDownload: (fileName: string) => void
    onDelete: (fileName: string) => void
    /** False on Explore example data, where the main file is not chosen yet. */
    hasMainFileColumn?: boolean
}

export const YourFilesTable: FC<YourFilesTableProps> = ({
    files,
    mainFile,
    templateFileNames = [],
    dataPartnerName,
    isEditable = true,
    canEditInIde = true,
    ideOwnerName = null,
    onSelectMain,
    onView,
    onEdit,
    onDownload,
    onDelete,
    hasMainFileColumn = true,
}) => {
    const [pendingDelete, setPendingDelete] = useState<string | null>(null)

    const confirmDelete = () => {
        if (pendingDelete) onDelete(pendingDelete)
        setPendingDelete(null)
    }

    return (
        <>
            <Table
                verticalSpacing="md"
                layout="fixed"
                w="100%"
                highlightOnHover
                highlightOnHoverColor={semanticColor('surface.sunken')}
            >
                <Table.Thead>
                    <Table.Tr>
                        <MainFileHeaderCell isVisible={hasMainFileColumn} />
                        <Table.Th miw={COLUMN_WIDTHS.fileName}>File name</Table.Th>
                        <Table.Th miw={COLUMN_WIDTHS.lastActivity}>Last activity</Table.Th>
                        <Table.Th w={COLUMN_WIDTHS.actions}>Actions</Table.Th>
                    </Table.Tr>
                </Table.Thead>
                <Table.Tbody {...mainFileGroupProps(hasMainFileColumn)}>
                    {files.map((file) => (
                        <FileRow
                            key={file.name}
                            file={file}
                            isMain={file.name === mainFile}
                            hasMainFileColumn={hasMainFileColumn}
                            isTemplate={templateFileNames.includes(file.name)}
                            dataPartnerName={dataPartnerName}
                            isEditable={isEditable}
                            canEditInIde={canEditInIde}
                            ideOwnerName={ideOwnerName}
                            onSelectMain={onSelectMain}
                            onView={onView}
                            onEdit={onEdit}
                            onDownload={onDownload}
                            onDelete={setPendingDelete}
                        />
                    ))}
                </Table.Tbody>
            </Table>
            {/* Mantine drops the last row's border; the design closes the table with one. */}
            <Divider />

            <SubmitConfirmationModal
                isOpen={pendingDelete !== null}
                onClose={() => setPendingDelete(null)}
                onConfirm={confirmDelete}
                title="Delete file?"
                body={<DeleteFileBody fileName={pendingDelete ?? ''} />}
                confirmLabel="Delete file"
                variant="error"
            />
        </>
    )
}
