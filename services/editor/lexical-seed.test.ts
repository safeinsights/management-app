import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'

import {
    NOTE_DRAFT_COLUMN,
    SLUG_TO_STUDY_COLUMN,
    seedClientId,
    seedYDocFromLexical,
    toLexicalJsonIfPlain,
} from './lexical-seed'

const SAMPLE_LEXICAL_JSON = JSON.stringify({
    root: {
        children: [
            {
                children: [
                    {
                        detail: 0,
                        format: 0,
                        mode: 'normal',
                        style: '',
                        text: 'Hello, collaborator!',
                        type: 'text',
                        version: 1,
                    },
                ],
                direction: null,
                format: '',
                indent: 0,
                type: 'paragraph',
                version: 1,
            },
        ],
        direction: null,
        format: '',
        indent: 0,
        type: 'root',
        version: 1,
    },
})

describe('seedYDocFromLexical', () => {
    it('returns false on null input', () => {
        const yDoc = new Y.Doc()
        expect(seedYDocFromLexical(yDoc, null)).toBe(false)
        expect(yDoc.share.size).toBe(0)
    })

    it('returns false on undefined input', () => {
        const yDoc = new Y.Doc()
        expect(seedYDocFromLexical(yDoc, undefined)).toBe(false)
        expect(yDoc.share.size).toBe(0)
    })

    it('returns false on empty/whitespace input', () => {
        const yDoc = new Y.Doc()
        expect(seedYDocFromLexical(yDoc, '')).toBe(false)
        expect(seedYDocFromLexical(yDoc, '   ')).toBe(false)
        expect(yDoc.share.size).toBe(0)
    })

    it('seeds the Y.Doc with the parsed Lexical JSON content', () => {
        const yDoc = new Y.Doc()
        expect(seedYDocFromLexical(yDoc, SAMPLE_LEXICAL_JSON)).toBe(true)
        // Lexical's CollabElementNode binds the editor root to Y.XmlText named 'root'.
        const root = yDoc.get('root', Y.XmlText)
        expect(root).toBeDefined()
        // Round-trip: the seeded text should appear somewhere in the Y.Doc state.
        const serialized = JSON.stringify(yDoc.toJSON())
        expect(serialized).toContain('Hello, collaborator!')
    })

    // OTTER-1123: the service restarts before the first edit, and a page that still holds the old seed reconnects.
    it('keeps the content once when a page holding an earlier seed merges into a new one', () => {
        const heldByPage = new Y.Doc()
        seedYDocFromLexical(heldByPage, SAMPLE_LEXICAL_JSON)
        const seededAgain = new Y.Doc()
        seedYDocFromLexical(seededAgain, SAMPLE_LEXICAL_JSON)

        Y.applyUpdate(seededAgain, Y.encodeStateAsUpdate(heldByPage))

        // One paragraph, not two.
        expect(seededAgain.get('root', Y.XmlText).length).toBe(1)
        expect(Y.encodeStateAsUpdate(seededAgain)).toEqual(Y.encodeStateAsUpdate(heldByPage))
    })

    // Another Lexical version can write other operations for the same content. Under one id Yjs would skip them.
    it('seeds under an id that changes with the Lexical version', () => {
        expect(seedClientId(SAMPLE_LEXICAL_JSON, '0.53.0')).not.toBe(seedClientId(SAMPLE_LEXICAL_JSON, '0.54.0'))

        const yDoc = new Y.Doc()
        seedYDocFromLexical(yDoc, SAMPLE_LEXICAL_JSON)
        const seededIds = [...Y.decodeStateVector(Y.encodeStateVector(yDoc)).keys()]
        expect(seededIds).toHaveLength(1)
        // Fails if lexical stops reporting its version.
        expect(seededIds).not.toContain(seedClientId(SAMPLE_LEXICAL_JSON, 'undefined'))
    })

    it('leaves the document its own client id, so later edits do not collide with the seed', () => {
        const yDoc = new Y.Doc()
        const { clientID } = yDoc
        seedYDocFromLexical(yDoc, SAMPLE_LEXICAL_JSON)
        expect(yDoc.clientID).toBe(clientID)
    })

    it('throws on malformed JSON so caller can decide how to handle corruption', () => {
        const yDoc = new Y.Doc()
        expect(() => seedYDocFromLexical(yDoc, '{ not json')).toThrow()
    })

    // Regression: pg returns a bare jsonb column as a parsed object, not a string.
    // The seeder requires the serialized string (it calls .trim()), so onLoadDocument
    // must cast the column to ::text. Passing the raw object throws — which the
    // call site previously swallowed, leaving collaborative editors blank.
    it('throws when handed a parsed object instead of a JSON string', () => {
        const yDoc = new Y.Doc()
        const parsedObject = JSON.parse(SAMPLE_LEXICAL_JSON) as unknown
        expect(() => seedYDocFromLexical(yDoc, parsedObject as string)).toThrow()
    })
})

describe('SLUG_TO_STUDY_COLUMN', () => {
    it('maps every proposal-text slug to a snake-cased column name', () => {
        expect(SLUG_TO_STUDY_COLUMN).toEqual({
            'research-questions': 'research_questions',
            'project-summary': 'project_summary',
            impact: 'impact',
            'additional-notes': 'additional_notes',
        })
    })
})

describe('NOTE_DRAFT_COLUMN', () => {
    it('maps both resubmission note kinds to their draft column', () => {
        expect(NOTE_DRAFT_COLUMN).toEqual({
            'proposal-resubmission-note': 'proposal_resubmission_note_draft',
            'code-resubmission-note': 'code_resubmission_note_draft',
        })
    })
})

describe('toLexicalJsonIfPlain', () => {
    it('returns null for null, undefined, and whitespace-only input', () => {
        expect(toLexicalJsonIfPlain(null)).toBeNull()
        expect(toLexicalJsonIfPlain(undefined)).toBeNull()
        expect(toLexicalJsonIfPlain('   ')).toBeNull()
    })

    it('passes valid Lexical JSON through untouched', () => {
        expect(toLexicalJsonIfPlain(SAMPLE_LEXICAL_JSON)).toBe(SAMPLE_LEXICAL_JSON)
    })

    it('wraps legacy plain-text drafts into a single-paragraph Lexical state', () => {
        const wrapped = toLexicalJsonIfPlain('a plain draft note')
        expect(wrapped).not.toBeNull()
        const parsed = JSON.parse(wrapped!)
        expect(parsed.root.children).toHaveLength(1)
        expect(parsed.root.children[0].children[0].text).toBe('a plain draft note')
    })

    it('wraps JSON-ish text that is not a Lexical state instead of passing it through', () => {
        const wrapped = toLexicalJsonIfPlain('{"not":"lexical"}')
        const parsed = JSON.parse(wrapped!)
        expect(parsed.root.children[0].children[0].text).toBe('{"not":"lexical"}')
    })

    it('produces output the seeder accepts', () => {
        const yDoc = new Y.Doc()
        expect(seedYDocFromLexical(yDoc, toLexicalJsonIfPlain('seed me'))).toBe(true)
    })
})
