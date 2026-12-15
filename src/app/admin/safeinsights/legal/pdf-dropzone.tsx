'use client'

import { useState, type FC } from '@/common'
import { Group, Paper, Stack, Text } from '@mantine/core'
import { Dropzone, PDF_MIME_TYPE } from '@mantine/dropzone'
import { FileArrowUpIcon, FilePdfIcon, UploadIcon } from '@phosphor-icons/react/dist/ssr'
import { MAX_LEGAL_DOCUMENT_BYTES, MAX_LEGAL_DOCUMENT_SIZE_TEXT } from '@/schema/legal-document'
import { fontWeight, semanticColor } from '@/theme/tokens'

const REJECTION_MESSAGE = `That file was not accepted. Upload a single PDF smaller than ${MAX_LEGAL_DOCUMENT_SIZE_TEXT}.`

const ChosenFile: FC<{ file: File | null }> = ({ file }) => {
    if (!file) return null

    return (
        <Group gap="xs" pt="sm">
            <FilePdfIcon size={20} />
            <Text size="sm">{file.name}</Text>
        </Group>
    )
}

const RejectionNotice: FC<{ isVisible: boolean }> = ({ isVisible }) => {
    if (!isVisible) return null

    return (
        <Text size="sm" c={semanticColor('error.text')} pt="sm">
            {REJECTION_MESSAGE}
        </Text>
    )
}

export const PdfDropzone: FC<{ label: string; file: File | null; onChange: (file: File) => void }> = ({
    label,
    file,
    onChange,
}) => {
    const [wasRejected, setWasRejected] = useState(false)

    const accept = (dropped: File) => {
        setWasRejected(false)
        onChange(dropped)
    }

    return (
        <Stack gap="xxs">
            <Text size="sm" fw={fontWeight.semibold}>
                {label}
            </Text>
            <Paper withBorder>
                <Dropzone
                    onDrop={([dropped]) => accept(dropped)}
                    inputProps={{ 'aria-label': label }}
                    onReject={() => setWasRejected(true)}
                    accept={PDF_MIME_TYPE}
                    maxFiles={1}
                    maxSize={MAX_LEGAL_DOCUMENT_BYTES}
                    p="md"
                >
                    <Group gap="xs" justify="center">
                        <Dropzone.Accept>
                            <UploadIcon size={24} />
                        </Dropzone.Accept>
                        <Dropzone.Idle>
                            <FileArrowUpIcon size={24} />
                        </Dropzone.Idle>
                        <Text size="sm" c="dimmed">
                            Choose a PDF to upload, or drag and drop it here
                        </Text>
                    </Group>
                </Dropzone>
            </Paper>
            <ChosenFile file={file} />
            <RejectionNotice isVisible={wasRejected} />
        </Stack>
    )
}
