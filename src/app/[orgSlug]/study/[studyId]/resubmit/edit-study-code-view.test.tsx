import { describe, expect, it } from 'vitest'
import type { StudyCodeIDE } from '@/hooks/use-ide-files'
import { NO_CHANGES_MESSAGE, SELECT_MAIN_FILE_MESSAGE } from '@/components/study/submit-code-error'
import { resubmitBlockedReason, sourcesBlockedReason } from './edit-study-code-view'

const ide = (overrides: Partial<StudyCodeIDE>) => overrides as StudyCodeIDE

describe('resubmitBlockedReason', () => {
    it('asks for files when the workspace is empty', () => {
        expect(resubmitBlockedReason(ide({ files: [], mainFile: '' }))).toBe(NO_CHANGES_MESSAGE)
    })

    it('asks for a main file when files are present without one', () => {
        expect(resubmitBlockedReason(ide({ files: ['a.R'], mainFile: '' }))).toBe(SELECT_MAIN_FILE_MESSAGE)
    })

    it('lets a complete workspace through', () => {
        expect(resubmitBlockedReason(ide({ files: ['a.R'], mainFile: 'a.R' }))).toBeNull()
    })

    // The Submit code page also refuses an unchanged workspace. This page must not: the researcher
    // may be resubmitting with only a note, and filesChanged is unreliable here anyway (OTTER-558).
    it('allows a resubmission that changed nothing but the note', () => {
        expect(resubmitBlockedReason(ide({ files: ['a.R'], mainFile: 'a.R', filesChanged: false }))).toBeNull()
    })
})

describe('sourcesBlockedReason', () => {
    const source = {} as Parameters<typeof sourcesBlockedReason>[0]['sources'][number]

    it('holds a resubmission back until every source that asked for changes is listed', () => {
        expect(sourcesBlockedReason({ sources: [], disabledReason: null }, ['a'])).toContain('have not loaded yet')
        expect(sourcesBlockedReason({ sources: [source], disabledReason: 'Add code' }, ['a'])).toBe('Add code')
        expect(sourcesBlockedReason({ sources: [source], disabledReason: null }, ['a'])).toBeNull()
        expect(sourcesBlockedReason({ sources: [], disabledReason: null }, [])).toBeNull()
    })
})
