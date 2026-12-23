'use client'

import { useEffect, useMemo, useState, type FC } from '@/common'
import { yaml } from '@codemirror/lang-yaml'
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint'
import type { Text } from '@codemirror/state'
import { rem } from '@mantine/core'
import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import type { LineDiagnostic } from './ruleset-diagnostics'

const toCodeMirror = (doc: Text, diagnostics: LineDiagnostic[]): Diagnostic[] =>
    diagnostics.map(({ line, severity, message }) => {
        const { from, to } = doc.line(Math.min(Math.max(line, 1), doc.lines))
        return { from, to, severity, message }
    })

// The diagnostics come from outside the editor (the YAML check and the last run), so they are pushed in
// rather than computed by a CodeMirror linter.
function useDiagnostics(diagnostics: LineDiagnostic[]) {
    const [view, setView] = useState<EditorView | null>(null)
    useEffect(() => {
        if (view) view.dispatch(setDiagnostics(view.state, toCodeMirror(view.state.doc, diagnostics)))
    }, [view, diagnostics])
    return setView
}

function useExtensions(label: string, isYaml: boolean) {
    return useMemo(
        () => [
            lintGutter(),
            EditorView.lineWrapping,
            EditorView.contentAttributes.of({ 'aria-label': label }),
            ...(isYaml ? [yaml()] : []),
        ],
        [label, isYaml],
    )
}

export const CodeEditor: FC<{
    label: string
    value: string
    diagnostics: LineDiagnostic[]
    isYaml?: boolean
    onChange?: (value: string) => void
}> = ({ label, value, diagnostics, isYaml = false, onChange }) => {
    const onCreateEditor = useDiagnostics(diagnostics)
    const extensions = useExtensions(label, isYaml)

    return (
        <CodeMirror
            value={value}
            onChange={onChange}
            readOnly={!onChange}
            extensions={extensions}
            onCreateEditor={onCreateEditor}
            height={rem(440)}
            basicSetup={{ foldGutter: false }}
        />
    )
}
