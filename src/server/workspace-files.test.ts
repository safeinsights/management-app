import { describe, expect, it } from 'vitest'
import { isStudyCodeFileName } from './workspace-files'

describe('isStudyCodeFileName', () => {
    it.each(['CLAUDE.md', '.claude-context-hash', '.claude', '.claude.json'])('excludes %s', (name) => {
        expect(isStudyCodeFileName(name)).toBe(false)
    })

    it.each(['main.R', 'README.md', 'claude.md', 'CLAUDE.md.R'])('keeps %s', (name) => {
        expect(isStudyCodeFileName(name)).toBe(true)
    })
})
