'use client'

import { useForm, useState, type FC } from '@/common'
import type { ScratchFile } from '@/lib/semgrep-rulesets/test-run'
import { Button, Chip, Group, Paper, Stack, Text, Textarea, TextInput } from '@mantine/core'
import { Dropzone } from '@mantine/dropzone'
import { FileArrowUpIcon } from '@phosphor-icons/react/dist/ssr'
import { fontWeight, semanticColor } from '@/theme/tokens'
import { CodeEditor } from './code-editor'
import type { LineDiagnostic } from './ruleset-diagnostics'

// The runner takes at most 6 MB in one synchronous call, rules and fixtures included.
const MAX_SCRATCH_BYTES = 1024 * 1024

function useScratchUpload(onAdd: (file: ScratchFile) => void) {
    const [wasRejected, setWasRejected] = useState(false)
    const onDrop = async (dropped: File[]) => {
        setWasRejected(false)
        for (const file of dropped) onAdd({ name: file.name, content: await file.text() })
    }
    return { wasRejected, onDrop, onReject: () => setWasRejected(true) }
}

const RejectionNotice: FC<{ isVisible: boolean }> = ({ isVisible }) => {
    if (!isVisible) return null

    return (
        <Text size="sm" c={semanticColor('error.text')}>
            That file was not accepted. Upload files smaller than 1 MB.
        </Text>
    )
}

const UploadDropzone: FC<{ onAdd: (file: ScratchFile) => void }> = ({ onAdd }) => {
    const { wasRejected, onDrop, onReject } = useScratchUpload(onAdd)

    return (
        <Stack gap="xxs">
            <Paper withBorder>
                <Dropzone onDrop={onDrop} onReject={onReject} maxSize={MAX_SCRATCH_BYTES} p="md">
                    <Group gap="xs" justify="center">
                        <FileArrowUpIcon size={24} />
                        <Text size="sm" c="dimmed">
                            Choose test files to upload, or drag and drop them here
                        </Text>
                    </Group>
                </Dropzone>
            </Paper>
            <RejectionNotice isVisible={wasRejected} />
        </Stack>
    )
}

function usePasteForm(onAdd: (file: ScratchFile) => void) {
    const form = useForm({
        initialValues: { name: '', content: '' },
        validate: {
            name: (name) => (/^[^/\0]+$/.test(name.trim()) ? null : 'Give the file a name, such as analysis.R'),
        },
    })
    const onSubmit = form.onSubmit(({ name, content }) => {
        onAdd({ name: name.trim(), content })
        form.reset()
    })
    return { form, onSubmit }
}

const PasteForm: FC<{ onAdd: (file: ScratchFile) => void }> = ({ onAdd }) => {
    const { form, onSubmit } = usePasteForm(onAdd)

    return (
        <form onSubmit={onSubmit}>
            <Stack gap="xs">
                <TextInput label="File name" placeholder="analysis.R" {...form.getInputProps('name')} />
                <Textarea label="Code" rows={6} {...form.getInputProps('content')} />
                <Group justify="flex-end">
                    <Button type="submit" variant="light" size="xs">
                        Add pasted file
                    </Button>
                </Group>
            </Stack>
        </form>
    )
}

const SelectedScratchFile: FC<{
    file: ScratchFile | null
    diagnostics: LineDiagnostic[]
    onRemove: (name: string) => void
}> = ({ file, diagnostics, onRemove }) => {
    if (!file) return null

    return (
        <Stack gap="xs">
            <Group justify="space-between">
                <Text fw={fontWeight.semibold}>{file.name}</Text>
                <Button variant="subtle" size="xs" color="red" onClick={() => onRemove(file.name)}>
                    Remove
                </Button>
            </Group>
            <CodeEditor label={`Test file ${file.name}`} value={file.content} diagnostics={diagnostics} />
        </Stack>
    )
}

export const ScratchFiles: FC<{
    files: ScratchFile[]
    selected: ScratchFile | null
    diagnostics: LineDiagnostic[]
    onSelect: (name: string) => void
    onAdd: (file: ScratchFile) => void
    onRemove: (name: string) => void
}> = ({ files, selected, diagnostics, onSelect, onAdd, onRemove }) => (
    <Stack gap="md">
        <Text size="sm" c="dimmed">
            Test files are only scanned: findings show at their lines after a run. They are not saved with the version.
        </Text>
        <UploadDropzone onAdd={onAdd} />
        <PasteForm onAdd={onAdd} />
        <Chip.Group value={selected?.name ?? null} onChange={onSelect}>
            <Group gap="xs">
                {files.map((file) => (
                    <Chip key={file.name} value={file.name}>
                        {file.name}
                    </Chip>
                ))}
            </Group>
        </Chip.Group>
        <SelectedScratchFile file={selected} diagnostics={diagnostics} onRemove={onRemove} />
    </Stack>
)
