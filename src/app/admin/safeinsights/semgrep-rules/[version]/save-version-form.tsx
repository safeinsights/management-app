'use client'

import { useForm, type FC } from '@/common'
import type { RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import { Button, Group, Textarea } from '@mantine/core'
import { useSaveRulesetVersion } from './use-ruleset-workspace'

function useSaveVersionForm(files: RulesetDraftFile[]) {
    const { save, isPending } = useSaveRulesetVersion()
    const form = useForm({
        initialValues: { changeNote: '' },
        validate: { changeNote: (note) => (note.trim() ? null : 'Say what changed') },
    })
    const onSubmit = form.onSubmit(({ changeNote }) => save({ files, changeNote: changeNote.trim() }))
    return { form, onSubmit, isPending }
}

// A saved version never changes, so saving always makes the next version.
export const SaveVersionForm: FC<{ files: RulesetDraftFile[]; isDirty: boolean }> = ({ files, isDirty }) => {
    const { form, onSubmit, isPending } = useSaveVersionForm(files)

    return (
        <form onSubmit={onSubmit}>
            <Group align="flex-end" gap="sm">
                <Textarea
                    label="Change note"
                    placeholder="What changed in this version"
                    rows={2}
                    maxLength={2000}
                    flex={1}
                    {...form.getInputProps('changeNote')}
                />
                <Button type="submit" loading={isPending} disabled={!isDirty}>
                    Save as new version
                </Button>
            </Group>
        </form>
    )
}
