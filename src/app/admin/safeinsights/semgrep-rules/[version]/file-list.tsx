'use client'

import { useForm, type FC } from '@/common'
import type { RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import { ActionIcon, Button, Group, NavLink, Stack, TextInput } from '@mantine/core'
import { FileCodeIcon, TrashIcon } from '@phosphor-icons/react/dist/ssr'
import { newFilePathError } from './use-ruleset-workspace'

function useAddFileForm(files: RulesetDraftFile[], onAdd: (path: string) => void) {
    const form = useForm({
        initialValues: { path: '' },
        validate: { path: (path) => newFilePathError(path.trim(), files) },
    })
    const onSubmit = form.onSubmit(({ path }) => {
        onAdd(path.trim())
        form.reset()
    })
    return { form, onSubmit }
}

const AddFileForm: FC<{ files: RulesetDraftFile[]; onAdd: (path: string) => void }> = ({ files, onAdd }) => {
    const { form, onSubmit } = useAddFileForm(files, onAdd)

    return (
        <form onSubmit={onSubmit}>
            <Group gap="xs" align="flex-start" wrap="nowrap">
                <TextInput
                    aria-label="New file path"
                    placeholder="rules/new-rule.yaml"
                    size="xs"
                    flex={1}
                    {...form.getInputProps('path')}
                />
                <Button type="submit" size="xs" variant="light">
                    Add
                </Button>
            </Group>
        </form>
    )
}

const FileRow: FC<{
    path: string
    isSelected: boolean
    onSelect: (path: string) => void
    onRemove: (path: string) => void
}> = ({ path, isSelected, onSelect, onRemove }) => {
    // The remove button sits inside the row, so its click must not also select the file.
    const remove = (event: React.MouseEvent) => {
        event.stopPropagation()
        onRemove(path)
    }

    return (
        <NavLink
            label={path}
            active={isSelected}
            leftSection={<FileCodeIcon size={16} />}
            onClick={() => onSelect(path)}
            rightSection={
                <ActionIcon component="span" variant="subtle" size="sm" aria-label={`Remove ${path}`} onClick={remove}>
                    <TrashIcon size={14} />
                </ActionIcon>
            }
        />
    )
}

export const FileList: FC<{
    files: RulesetDraftFile[]
    selectedPath: string | null
    onSelect: (path: string) => void
    onAdd: (path: string) => void
    onRemove: (path: string) => void
}> = ({ files, selectedPath, onSelect, onAdd, onRemove }) => (
    <Stack gap="xs">
        <Stack gap={0}>
            {files.map((file) => (
                <FileRow
                    key={file.path}
                    path={file.path}
                    isSelected={file.path === selectedPath}
                    onSelect={onSelect}
                    onRemove={onRemove}
                />
            ))}
        </Stack>
        <AddFileForm files={files} onAdd={onAdd} />
    </Stack>
)
