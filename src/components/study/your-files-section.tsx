'use client'

import { useRef, type FC, type ReactNode } from 'react'
import { Divider, Group, Paper, Skeleton, Stack, Text, Title } from '@mantine/core'
import { FileOrImagePreviewModal } from '@/components/modals/file-or-image-preview-modal'
import { BUTTON_SIZES } from '@/components/ui/theme-components'
import type { StudyCodeIDE } from '@/hooks/use-ide-files'
import { AlreadyHaveCodeSection } from './already-have-code-section'
import { FileDropOverlay } from './file-drop-overlay'
import { IdeLaunchFailedModal } from './ide-launch-failed-modal'
import { IdeLaunchProgressModal } from './ide-launch-progress-modal'
import { ReplaceFileModal } from './replace-file-modal'
import { SubmitCodeError } from './submit-code-error'
import { StudyCodeEmptyView } from './study-code-empty-view'
import { showsLaunchIdeControl, type YourFilesLayout } from './study-code-files'
import { IdeLaunchAction } from './launch-ide-control'
import { FILES_CARD_TITLE, YourFilesTable } from './your-files-table'
import { semanticColor } from '@/theme/tokens'

type FilesBodyProps = {
    ide: StudyCodeIDE
    dataPartnerName: string
    isEditable: boolean
    showLaunchIde: boolean
    submitError: string | null
    openRef: React.RefObject<(() => void) | null>
    layout: YourFilesLayout
}

const FilesBody: FC<FilesBodyProps> = ({
    ide,
    dataPartnerName,
    isEditable,
    showLaunchIde,
    submitError,
    openRef,
    layout,
}) => {
    // View-only has to reach the dropzone itself, not just the link that opens it: a drag-and-drop
    // onto the table bypasses "Already have code?" entirely.
    const isDropDisabled = !isEditable || ide.isUploading

    if (ide.isLoadingFiles) return <Skeleton height={240} radius="md" />

    const table = (
        <YourFilesTable
            files={ide.fileDetails}
            mainFile={ide.mainFile}
            templateFileNames={ide.templateFileNames}
            dataPartnerName={dataPartnerName}
            isEditable={isEditable}
            canEditInIde={ide.canEditInIde}
            ideOwnerName={ide.ideOwnerName}
            onSelectMain={ide.setMainFile}
            onView={ide.viewFile}
            onEdit={ide.editFileInIde}
            onDownload={ide.downloadFile}
            onDelete={ide.removeFile}
            hasMainFileColumn={layout !== 'explore'}
        />
    )

    // No upload and no main file before the proposal is approved, so none of the paths below apply.
    if (layout === 'explore') return table

    if (ide.showEmptyState) {
        return (
            <StudyCodeEmptyView
                isEditable={isEditable}
                launchWorkspace={ide.launchWorkspace}
                isLaunching={ide.isLaunching}
                launchLastUpdatedAt={ide.launchLastUpdatedAt}
                launchBuildLog={ide.launchBuildLog}
                launchAgentLog={ide.launchAgentLog}
                uploadFiles={ide.uploadFiles}
                isUploading={ide.isUploading}
                starterFiles={ide.starterFiles}
                showLaunchIde={showLaunchIde}
                isIdeClaimed={ide.isIdeClaimed}
                canEditInIde={ide.canEditInIde}
                ideOwnerName={ide.ideOwnerName}
            />
        )
    }

    return (
        <Stack gap="md">
            {/* Wraps the table so a drop and the "Already have code?" link take one path. */}
            <FileDropOverlay
                onDrop={ide.uploadFiles}
                disabled={isDropDisabled}
                showHelperText={false}
                openRef={openRef}
            >
                {table}
            </FileDropOverlay>
            <SubmitCodeError message={submitError} />
            <AlreadyHaveCodeSection isVisible={isEditable} openRef={openRef} />
        </Stack>
    )
}

const SectionDescription: FC<{ text?: string }> = ({ text }) => {
    if (!text) return null

    return (
        <Text size="sm" c={semanticColor('text.primary')}>
            {text}
        </Text>
    )
}

type SectionHeadingProps = { description?: string; fz: 'md' | 'lg' | 'xl'; mih?: number }

const SectionHeading: FC<SectionHeadingProps> = ({ description, fz, mih }) => (
    <Stack gap="xxs" mih={mih} justify="center">
        <Title order={3} fz={fz} c={semanticColor('text.primary')}>
            {FILES_CARD_TITLE}
        </Title>
        <SectionDescription text={description} />
    </Stack>
)

type SectionLayoutProps = {
    isVisible: boolean
    layout: YourFilesLayout
    description?: string
    launchControl: ReactNode
    body: ReactNode
}

/**
 * Nested inside another panel (/resubmit puts it under the step header) the card chrome and the
 * Launch IDE button belong to that panel, so this renders the heading and the files alone. Explore
 * example data also sits inside the step card, but keeps Launch IDE on its own header row.
 */
const SectionLayout: FC<SectionLayoutProps> = ({ isVisible, layout, description, launchControl, body }) => {
    if (!isVisible) return null

    if (layout === 'explore') {
        return (
            <Stack gap="lg" data-testid="your-files-section">
                <Group justify="space-between" wrap="nowrap">
                    <SectionHeading fz="xl" mih={BUTTON_SIZES.md.height} />
                    {launchControl}
                </Group>
                {body}
            </Stack>
        )
    }

    if (layout === 'nested') {
        return (
            <Stack gap="lg" data-testid="your-files-section">
                <SectionHeading description={description} fz="md" />
                {body}
            </Stack>
        )
    }

    return (
        <Paper p="xxl" data-testid="your-files-section">
            <Group justify="space-between" wrap="nowrap" align="flex-start">
                {/* Centres the title on Launch IDE, not on the lock helper under it. */}
                <SectionHeading description={description} fz="lg" mih={BUTTON_SIZES.md.height} />
                {launchControl}
            </Group>
            <Divider my="lg" data-testid="your-files-divider" />
            {body}
        </Paper>
    )
}

type YourFilesSectionProps = {
    ide: StudyCodeIDE
    dataPartnerName: string
    /** Set once a submit attempt was blocked; rendered under the table, per the design. */
    submitError?: string | null
    /** False puts the table in view-only mode: the star and the row actions go disabled. */
    isEditable?: boolean
    showLaunchIde?: boolean
    /** Sits under the section title; only /resubmit asks for one (OTTER-778). */
    description?: string
    layout?: YourFilesLayout
    /** False leaves only the dialogs, for a page that launches the IDE for other files than these. */
    showsFiles?: boolean
}

/**
 * The Files card. Standalone so the view-only code screens and /resubmit can adopt it without
 * inheriting the Submit code page's chrome.
 *
 * OTTER-693 gap: starter files only reach the workspace on the first IDE launch, so the template
 * row the design shows on first page load is missing until someone launches. Until that pre-load
 * lands, the empty view keeps its own launch affordance and this card gates on review state.
 */
export const YourFilesSection: FC<YourFilesSectionProps> = ({
    ide,
    dataPartnerName,
    submitError = null,
    isEditable = true,
    showLaunchIde = true,
    description,
    layout = 'card',
    showsFiles = true,
}) => {
    // The dropzone and everything that opens it have to sit under one component.
    const openRef = useRef<() => void>(null)

    // Launch IDE alone: per the design the header has no upload control, and uploading is reached
    // through "Already have code?" or a drop onto the table. Nested, the enclosing panel owns the
    // header row and renders its own, so building one here would risk a second on screen.
    const launchControl =
        layout === 'nested' ? null : (
            <IdeLaunchAction
                ide={ide}
                isVisible={showsLaunchIdeControl({ ide, isEditable, showLaunchIde, layout })}
                helperPlacement={layout === 'explore' ? 'beside' : 'below'}
            />
        )

    const body = (
        <FilesBody
            ide={ide}
            dataPartnerName={dataPartnerName}
            isEditable={isEditable}
            showLaunchIde={showLaunchIde}
            submitError={submitError}
            openRef={openRef}
            layout={layout}
        />
    )

    return (
        <>
            <SectionLayout
                isVisible={showsFiles}
                layout={layout}
                description={description}
                launchControl={launchControl}
                body={body}
            />

            <FileOrImagePreviewModal file={ide.viewingFile} onClose={ide.closeFileViewer} />

            <ReplaceFileModal file={ide.pendingDuplicate} onResolve={ide.resolveDuplicate} />

            <IdeLaunchProgressModal
                isOpen={ide.isLaunching}
                onAbandon={ide.abandonLaunch}
                dataPartnerName={dataPartnerName}
                buildLog={ide.launchBuildLog}
                agentLog={ide.launchAgentLog}
            />

            {/* Retry re-launches rather than just dismissing: clearing the error alone would leave
                the researcher looking at an unchanged card with no sign of what to do next. */}
            <IdeLaunchFailedModal
                isOpen={Boolean(ide.launchError)}
                onClose={ide.clearLaunchError}
                onRetry={ide.launchWorkspace}
                supportRef={ide.launchErrorEventId}
                reason={ide.launchFailureReason}
            />
        </>
    )
}
