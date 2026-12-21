// Server-side seeding of fresh Y.Docs from existing Lexical JSON columns.
// Replaces the client-side `shouldBootstrap` + `initialContent` path on the
// proposal text fields, eliminating the race where two clients hitting first
// open simultaneously would each bootstrap and CRDT-additive-merge into
// duplicated content. Hocuspocus serializes `onLoadDocument` per document, so
// this seeding runs at most once per fresh Y.Doc.
//
// Mirrors the `initializeEditor` path inside `@lexical/react`'s
// `LexicalCollaborationPlugin` but headless (no DOM) and synchronous from the
// server's perspective.

import { createHash } from 'node:crypto'

import { createHeadlessEditor } from '@lexical/headless'
import { LinkNode } from '@lexical/link'
import { ListItemNode, ListNode } from '@lexical/list'
import { createBinding, syncLexicalUpdateToYjs, type Provider } from '@lexical/yjs'
import { HISTORY_MERGE_TAG, type Klass, type LexicalEditor, type LexicalNode } from 'lexical'
import * as Y from 'yjs'

import type { ProposalTextSlug } from './auth.ts'

// Mirrors src/components/editable-text/config.ts:lexicalNodes. Duplicated
// because that file pulls in the React lexical packages, which the headless
// editor service must not depend on.
const SEED_NODES: Klass<LexicalNode>[] = [ListNode, ListItemNode, LinkNode]

// Slug → snake-cased study column. Duplicated locally; both ends of the slug
// list are stable.
export const SLUG_TO_STUDY_COLUMN: Record<ProposalTextSlug, string> = {
    'research-questions': 'research_questions',
    'project-summary': 'project_summary',
    impact: 'impact',
    'additional-notes': 'additional_notes',
}

// Note kind → its draft column, which seeds the shared note the first time it opens.
export const NOTE_DRAFT_COLUMN = {
    'proposal-resubmission-note': 'proposal_resubmission_note_draft',
    'code-resubmission-note': 'code_resubmission_note_draft',
} as const

// The note draft column holds plain text (pre-OTTER-658 rows) or Lexical JSON;
// normalize either into seedable Lexical JSON. Mirrors src/lib/lexical.ts's
// isValidLexicalState/lexicalJson pair, duplicated per this service's policy.
export function toLexicalJsonIfPlain(value: string | null | undefined): string | null {
    if (!value) return null
    const trimmed = value.trim()
    if (trimmed.length === 0) return null

    try {
        const state = JSON.parse(trimmed)
        const root = state?.root
        if (root && Array.isArray(root.children) && root.children.length > 0) return trimmed
    } catch {
        // fall through: not JSON, treat as plain text
    }

    return JSON.stringify({
        root: {
            type: 'root',
            children: [{ type: 'paragraph', children: [{ type: 'text', text: value }] }],
        },
    })
}

// Stub Provider satisfying the @lexical/yjs binding's structural type. The
// binding doesn't dispatch awareness or remote events during a one-shot seed,
// so all the listeners are no-ops.
function createStubProvider(): Provider {
    return {
        awareness: {
            getLocalState: () => null,
            setLocalState: () => {},
            getStates: () => new Map(),
            on: () => {},
            off: () => {},
            setLocalStateField: () => {},
        },
        connect: () => {},
        disconnect: () => {},
        on: () => {},
        off: () => {},
    }
}

// A seed is not stored until the first edit, so a restarted service seeds again and a reconnecting page
// merges both. Yjs keeps one copy if an equal id means equal operations (OTTER-1123), so the id changes
// with everything that changes the operations: the content and the Lexical version.
export const seedClientId = (content: string, lexicalVersion: string) =>
    createHash('sha256').update(lexicalVersion).update(content).digest().readUInt32BE(0)

// Seeds the supplied Y.Doc from a stored Lexical JSON string. No-op (returns
// false) when the JSON is empty/falsy. Returns true on a successful seed.
//
// Throws on malformed JSON or invalid Lexical structure so the caller can
// decide whether to swallow the error (typical: log and continue with an
// empty Y.Doc rather than block the connection on a corrupt DB column).
export function seedYDocFromLexical(yDoc: Y.Doc, lexicalJson: string | null | undefined): boolean {
    if (!lexicalJson) return false
    const trimmed = lexicalJson.trim()
    if (trimmed.length === 0) return false

    const editor = createHeadlessEditor({
        namespace: 'editor-seed',
        nodes: SEED_NODES,
        onError: (error) => {
            throw error
        },
    })

    const provider = createStubProvider()
    const docMap = new Map<string, Y.Doc>()
    const id = 'seed'
    docMap.set(id, yDoc)

    const binding = createBinding(editor, provider, id, yDoc, docMap)

    // Match the `useYjsCollaboration` registration: every editor update is
    // streamed into the Y.Doc via the binding. This is what populates the Y.Doc
    // from the parsed editor state below.
    const removeListener = editor.registerUpdateListener(
        ({ prevEditorState, editorState, dirtyLeaves, dirtyElements, normalizedNodes, tags }) => {
            syncLexicalUpdateToYjs(
                binding,
                provider,
                prevEditorState,
                editorState,
                dirtyElements,
                dirtyLeaves,
                normalizedNodes,
                tags,
            )
        },
    )

    const ownClientId = yDoc.clientID
    // lexical exports the LexicalEditor class as a type only, so the instance is the way to its version.
    const { version } = editor.constructor as typeof LexicalEditor
    yDoc.clientID = seedClientId(trimmed, String(version))
    try {
        const parsed = editor.parseEditorState(trimmed)
        editor.setEditorState(parsed, { tag: HISTORY_MERGE_TAG })
    } finally {
        yDoc.clientID = ownClientId
        removeListener()
    }

    return true
}
