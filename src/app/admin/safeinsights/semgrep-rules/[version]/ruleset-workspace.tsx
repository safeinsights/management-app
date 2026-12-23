'use client'

import type { FC } from '@/common'
import type { RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import { Button, Grid, Group, Paper, Stack, Tabs, Text } from '@mantine/core'
import { PlayIcon } from '@phosphor-icons/react/dist/ssr'
import { CodeEditor } from './code-editor'
import { FileList } from './file-list'
import { FixtureResults } from './fixture-results'
import { RuleCompanion } from './rule-companion'
import { RunSummary } from './run-summary'
import { SaveVersionForm } from './save-version-form'
import { ScratchFiles } from './scratch-files'
import {
    useFileDiagnostics,
    useRulesetFiles,
    useRulesTestRun,
    useScratchDiagnostics,
    useScratchFiles,
} from './use-ruleset-workspace'

function useRulesetWorkspace(initialFiles: RulesetDraftFile[]) {
    const testRun = useRulesTestRun()
    // A run's results describe the files as they were, so any change drops them.
    const ruleset = useRulesetFiles(initialFiles, testRun.reset)
    const scratch = useScratchFiles(testRun.reset)
    const fileDiagnostics = useFileDiagnostics(ruleset.selected, testRun.result)
    const scratchDiagnostics = useScratchDiagnostics(scratch.selected, testRun.result)
    const runTests = () => testRun.run({ files: ruleset.files, scratchFiles: scratch.scratchFiles })
    return { ruleset, scratch, testRun, fileDiagnostics, scratchDiagnostics, runTests }
}

const SelectedFileEditor: FC<{
    file: RulesetDraftFile | null
    diagnostics: ReturnType<typeof useFileDiagnostics>
    onChange: (content: string) => void
}> = ({ file, diagnostics, onChange }) => {
    if (!file) return <Text c="dimmed">Choose a file to edit.</Text>

    return (
        <CodeEditor
            key={file.path}
            label={`Edit ${file.path}`}
            value={file.content}
            diagnostics={diagnostics}
            isYaml={file.path.endsWith('.yaml') || file.path.endsWith('.yml')}
            onChange={onChange}
        />
    )
}

export const RulesetWorkspace: FC<{ initialFiles: RulesetDraftFile[]; canRunTests: boolean }> = ({
    initialFiles,
    canRunTests,
}) => {
    const { ruleset, scratch, testRun, fileDiagnostics, scratchDiagnostics, runTests } =
        useRulesetWorkspace(initialFiles)

    return (
        <Stack gap="lg">
            <Grid>
                <Grid.Col span={{ base: 12, md: 3, xl: 2 }}>
                    <FileList
                        files={ruleset.files}
                        selectedPath={ruleset.selected?.path ?? null}
                        onSelect={ruleset.select}
                        onAdd={ruleset.addFile}
                        onRemove={ruleset.removeFile}
                    />
                </Grid.Col>
                <Grid.Col span={{ base: 12, md: 9, xl: 6 }}>
                    <Paper withBorder>
                        <SelectedFileEditor
                            file={ruleset.selected}
                            diagnostics={fileDiagnostics}
                            onChange={ruleset.updateSelected}
                        />
                    </Paper>
                </Grid.Col>
                <Grid.Col span={{ base: 12, xl: 4 }}>
                    <RuleCompanion
                        files={ruleset.files}
                        scratchFiles={scratch.scratchFiles}
                        onAccept={ruleset.putFile}
                    />
                </Grid.Col>
            </Grid>
            <SaveVersionForm files={ruleset.files} isDirty={ruleset.isDirty} />
            <Group justify="space-between">
                <Text size="sm" c="dimmed">
                    A run scans the fixtures and test files with the rules as they are in the editor, saved or not.
                </Text>
                <Button
                    leftSection={<PlayIcon />}
                    onClick={runTests}
                    loading={testRun.isPending}
                    disabled={!canRunTests}
                >
                    Run tests
                </Button>
            </Group>
            <RunSummary result={testRun.result} />
            <Tabs defaultValue="test-files">
                <Tabs.List>
                    <Tabs.Tab value="test-files">Test files</Tabs.Tab>
                    <Tabs.Tab value="fixtures">Fixture results</Tabs.Tab>
                </Tabs.List>
                <Tabs.Panel value="test-files" pt="md">
                    <ScratchFiles
                        files={scratch.scratchFiles}
                        selected={scratch.selected}
                        diagnostics={scratchDiagnostics}
                        onSelect={scratch.select}
                        onAdd={scratch.addScratchFile}
                        onRemove={scratch.removeScratchFile}
                    />
                </Tabs.Panel>
                <Tabs.Panel value="fixtures" pt="md">
                    <FixtureResults result={testRun.result} files={ruleset.files} />
                </Tabs.Panel>
            </Tabs>
        </Stack>
    )
}
