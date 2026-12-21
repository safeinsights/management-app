'use client'

import { useRef, useState, type ReactNode, type DragEvent, type MouseEvent, type RefObject } from 'react'
import { Anchor, Box, Overlay, Paper, Stack, Text, ThemeIcon } from '@mantine/core'
import { Dropzone, type FileWithPath } from '@mantine/dropzone'
import { FileArrowUpIcon } from '@phosphor-icons/react/dist/ssr'
import {
    ACCEPTED_FILE_TYPES,
    ACCEPTED_FILE_FORMATS_TEXT,
    hasAcceptedExtension,
    MAX_UPLOAD_FILE_BYTES,
    MAX_UPLOAD_FILE_TEXT,
} from '@/lib/types'
import { showUploadFailed } from './upload-notifications'
import { showToast } from '@/components/toast-notifications'
import { fontWeight } from '@/theme/tokens'

function DragOverlayBanner({ isVisible }: { isVisible: boolean }) {
    if (!isVisible) return null
    return (
        <Overlay backgroundOpacity={0.45} radius="md" zIndex={10} center className="click-through">
            <Paper p="lg" radius="md" shadow="md">
                <Stack align="center" gap="xs">
                    <ThemeIcon variant="light" color="blue" size="xl" radius="xl">
                        <FileArrowUpIcon size={28} />
                    </ThemeIcon>
                    <Text fw={fontWeight.semibold} size="md">
                        Drop files to include
                    </Text>
                    <Text size="xs" c="dimmed">
                        {ACCEPTED_FILE_FORMATS_TEXT}
                    </Text>
                </Stack>
            </Paper>
        </Overlay>
    )
}

function HelperText({ isVisible, openRef }: { isVisible: boolean; openRef: RefObject<(() => void) | null> }) {
    if (!isVisible) return null
    return (
        <Text fs="italic" size="sm" c="dimmed" mt="xs">
            Include additional files by dropping them above or by{' '}
            <Anchor component="button" type="button" size="sm" fs="italic" onClick={() => openRef.current?.()}>
                clicking here
            </Anchor>
            .
        </Text>
    )
}

// The browser fires no change event for a file the input already holds, so choosing the same file
// again after closing "Replace existing file?" did nothing (OTTER-1104).
function clearPreviousSelection(event: MouseEvent<HTMLInputElement>) {
    event.currentTarget.value = ''
}

interface FileDropOverlayProps {
    onDrop: (files: FileWithPath[]) => void
    children: ReactNode
    disabled?: boolean
    showHelperText?: boolean
    openRef?: RefObject<(() => void) | null>
}

export function FileDropOverlay({
    onDrop,
    children,
    disabled,
    showHelperText = true,
    openRef: externalOpenRef,
}: FileDropOverlayProps) {
    const internalOpenRef = useRef<() => void>(null)
    const openRef = externalOpenRef ?? internalOpenRef
    const [isDragging, setIsDragging] = useState(false)
    const dragCounter = useRef(0)

    const handleDragEnter = (e: DragEvent) => {
        e.preventDefault()
        dragCounter.current++
        if (dragCounter.current === 1) setIsDragging(true)
    }

    const handleDragLeave = (e: DragEvent) => {
        e.preventDefault()
        dragCounter.current--
        if (dragCounter.current === 0) setIsDragging(false)
    }

    const handleDragDrop = () => {
        dragCounter.current = 0
        setIsDragging(false)
    }

    const handleDrop = (files: FileWithPath[]) => {
        const wrongType = files.filter((f) => !hasAcceptedExtension(f.name))
        const tooBig = files.filter((f) => hasAcceptedExtension(f.name) && f.size > MAX_UPLOAD_FILE_BYTES)
        const accepted = files.filter((f) => hasAcceptedExtension(f.name) && f.size <= MAX_UPLOAD_FILE_BYTES)

        if (wrongType.length > 0) {
            showToast({
                category: 'error',
                title: 'Unsupported file type',
                message: `${wrongType.map((f) => f.name).join(', ')} — ${ACCEPTED_FILE_FORMATS_TEXT}`,
            })
        }

        // One toast per file rather than a combined one: OTTER-693 names the file in the title, so
        // a batch where only some files are oversized still says which.
        tooBig.forEach((file) => showUploadFailed(file.name, MAX_UPLOAD_FILE_TEXT))

        if (accepted.length > 0) {
            onDrop(accepted)
        }
    }

    return (
        <Box pos="relative" onDragEnter={handleDragEnter} onDragLeave={handleDragLeave} onDrop={handleDragDrop}>
            <Dropzone
                data-testid="file-drop-zone"
                openRef={openRef}
                inputProps={{ 'aria-label': 'Upload code files', onClick: clearPreviousSelection }}
                onDrop={handleDrop}
                accept={ACCEPTED_FILE_TYPES}
                activateOnClick={false}
                disabled={disabled}
                unstyled
            >
                {children}
            </Dropzone>

            <DragOverlayBanner isVisible={isDragging && !disabled} />

            <HelperText isVisible={showHelperText} openRef={openRef} />
        </Box>
    )
}
