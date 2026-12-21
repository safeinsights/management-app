'use client'

import { useMemo, useMutation, useState } from '@/common'
import { reportMutationError } from '@/components/errors'
import { showToast } from '@/components/toast-notifications'
import { Routes } from '@/lib/routes'
import { isScratchDirPath, SCRATCH_DIR, type RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import type { ScratchFile } from '@/lib/semgrep-rulesets/test-run'
import { semgrepRulesetQueryKeys } from '@/schema/semgrep-ruleset'
import { createSemgrepRulesetDraftAction, runSemgrepRulesTestAction } from '@/server/actions/semgrep-ruleset.actions'
import { useRouter } from 'next/navigation'
import { distinctPaths, isRulesetFilePath } from '../../../../../../services/semgrep-runner/protocol'
import { runDiagnostics, yamlDiagnostics, type LineDiagnostic } from './ruleset-diagnostics'

const isRuleFilePath = (path: string) => path.startsWith('rules/')

export function newFilePathError(path: string, files: RulesetDraftFile[]): string | null {
    if (files.some((file) => file.path === path)) return 'A file with this path already exists'
    if (!isRulesetFilePath(path)) return 'Use rules/<name>.yaml for a rule or tests/<path> for a fixture'
    if (isScratchDirPath(path)) return `${SCRATCH_DIR}/ is kept for test files`
    // The same check as rulesetFilesSchema, so the editor cannot add a file that a save refuses.
    if (!distinctPaths([...files, { path }])) return 'A folder in this path is a file, or this path is a folder'
    return null
}

// onChange runs on every edit, so the caller can drop a test run that no longer matches the files.
export function useRulesetFiles(initialFiles: RulesetDraftFile[], onChange: () => void) {
    const [files, setFiles] = useState(initialFiles)
    const [selectedPath, setSelectedPath] = useState<string | null>(initialFiles[0]?.path ?? null)
    const selected = files.find((file) => file.path === selectedPath) ?? null
    const isDirty = JSON.stringify(files) !== JSON.stringify(initialFiles)

    const updateSelected = (content: string) => {
        setFiles((current) => current.map((file) => (file.path === selectedPath ? { ...file, content } : file)))
        onChange()
    }

    // Adds the file, or replaces its content, and opens it.
    const putFile = (file: RulesetDraftFile) => {
        setFiles((current) =>
            [...current.filter((existing) => existing.path !== file.path), file].sort((a, b) =>
                a.path.localeCompare(b.path),
            ),
        )
        setSelectedPath(file.path)
        onChange()
    }

    const addFile = (path: string) => putFile({ path, content: '' })

    const removeFile = (path: string) => {
        setFiles((current) => current.filter((file) => file.path !== path))
        if (path === selectedPath) setSelectedPath(null)
        onChange()
    }

    return { files, selected, isDirty, select: setSelectedPath, updateSelected, addFile, putFile, removeFile }
}

export function useScratchFiles(onChange: () => void) {
    const [scratchFiles, setScratchFiles] = useState<ScratchFile[]>([])
    const [selectedName, setSelectedName] = useState<string | null>(null)

    // A file with the same name replaces the earlier one, so a re-upload picks up the new contents.
    const addScratchFile = (file: ScratchFile) => {
        setScratchFiles((current) => [...current.filter((existing) => existing.name !== file.name), file])
        setSelectedName(file.name)
        onChange()
    }

    const removeScratchFile = (name: string) => {
        setScratchFiles((current) => current.filter((file) => file.name !== name))
        if (name === selectedName) setSelectedName(null)
        onChange()
    }

    const selected = scratchFiles.find((file) => file.name === selectedName) ?? null
    return { scratchFiles, selected, select: setSelectedName, addScratchFile, removeScratchFile }
}

export function useRulesTestRun() {
    const { mutate, data, isPending, reset } = useMutation({
        mutationFn: runSemgrepRulesTestAction,
        onError: reportMutationError('Test run failed'),
    })
    return { run: mutate, result: data ?? null, isPending, reset }
}

export function useFileDiagnostics(
    file: RulesetDraftFile | null,
    result: ReturnType<typeof useRulesTestRun>['result'],
) {
    return useMemo<LineDiagnostic[]>(() => {
        if (!file) return []
        const syntax = isRuleFilePath(file.path) ? yamlDiagnostics(file.content) : []
        return [...syntax, ...runDiagnostics(result, { kind: 'ruleset', path: file.path })]
    }, [file, result])
}

export function useScratchDiagnostics(file: ScratchFile | null, result: ReturnType<typeof useRulesTestRun>['result']) {
    return useMemo(() => (file ? runDiagnostics(result, { kind: 'scratch', name: file.name }) : []), [file, result])
}

export function useSaveRulesetVersion() {
    const router = useRouter()
    const { mutate, isPending } = useMutation({
        mutationFn: createSemgrepRulesetDraftAction,
        invalidates: () => [semgrepRulesetQueryKeys.versions()],
        onSuccess: ({ version }) => {
            showToast({ category: 'success', title: 'Version saved', message: `Saved as ${version}.` })
            router.push(Routes.adminSafeinsightsSemgrepRuleVersion({ version }))
        },
        onError: reportMutationError('Save failed'),
    })
    return { save: mutate, isPending }
}
