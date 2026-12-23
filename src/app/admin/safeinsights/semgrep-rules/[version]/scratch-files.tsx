'use client'

import { useForm, useState, type FC } from '@/common'
import {
    MAX_SCRATCH_FILE_BYTES,
    MAX_SCRATCH_FILES,
    MAX_SCRATCH_TOTAL_BYTES,
    scratchBytes,
    scratchFilesSchema,
    type ScratchFile,
} from '@/lib/semgrep-rulesets/test-run'
import { Button, Chip, Group, Paper, Stack, Text, Textarea, TextInput } from '@mantine/core'
import { Dropzone } from '@mantine/dropzone'
import { FileArrowUpIcon } from '@phosphor-icons/react/dist/ssr'
import { fontWeight, semanticColor } from '@/theme/tokens'
import { CodeEditor } from './code-editor'
import type { LineDiagnostic } from './ruleset-diagnostics'

// A file with the same name replaces the one in the list, so it does not count twice.
export function fitsScratchBudget(files: ScratchFile[], added: ScratchFile[]): boolean {
    const addedNames = new Set(added.map((file) => file.name))
    const kept = files.filter((file) => !addedNames.has(file.name))
    return (
        kept.length + added.length <= MAX_SCRATCH_FILES && scratchBytes([...kept, ...added]) <= MAX_SCRATCH_TOTAL_BYTES
    )
}

function useScratchUpload(files: ScratchFile[], onAdd: (file: ScratchFile) => void) {
    const [wasRejected, setWasRejected] = useState(false)
    const onDrop = async (dropped: File[]) => {
        const added = await Promise.all(dropped.map(async (file) => ({ name: file.name, content: await file.text() })))
        const fits = fitsScratchBudget(files, added)
        setWasRejected(!fits)
        if (fits) added.forEach(onAdd)
    }
    return { wasRejected, onDrop, onReject: () => setWasRejected(true) }
}

const RejectionNotice: FC<{ isVisible: boolean }> = ({ isVisible }) => {
    if (!isVisible) return null

    return (
        <Text size="sm" c={semanticColor('error.text')}>
            Those files were not accepted. Upload files smaller than 1 MB, at most {MAX_SCRATCH_FILES} files and 3 MB in
            total.
        </Text>
    )
}

const UploadDropzone: FC<{ files: ScratchFile[]; onAdd: (file: ScratchFile) => void }> = ({ files, onAdd }) => {
    const { wasRejected, onDrop, onReject } = useScratchUpload(files, onAdd)

    return (
        <Stack gap="xxs">
            <Paper withBorder>
                <Dropzone onDrop={onDrop} onReject={onReject} maxSize={MAX_SCRATCH_FILE_BYTES} p="md">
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

function usePasteForm(files: ScratchFile[], onAdd: (file: ScratchFile) => void) {
    const form = useForm({
        initialValues: { name: '', content: '' },
        validate: {
            name: (name) =>
                scratchFilesSchema.element.shape.name.safeParse(name.trim()).success
                    ? null
                    : 'Give the file a name, such as analysis.R',
            content: (content, { name }) =>
                fitsScratchBudget(files, [{ name: name.trim(), content }])
                    ? null
                    : `Test files can be at most ${MAX_SCRATCH_FILES} files and 3 MB in total`,
        },
    })
    const onSubmit = form.onSubmit(({ name, content }) => {
        onAdd({ name: name.trim(), content })
        form.reset()
    })
    return { form, onSubmit }
}

const PasteForm: FC<{ files: ScratchFile[]; onAdd: (file: ScratchFile) => void }> = ({ files, onAdd }) => {
    const { form, onSubmit } = usePasteForm(files, onAdd)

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
        <UploadDropzone files={files} onAdd={onAdd} />
        <PasteForm files={files} onAdd={onAdd} />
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
