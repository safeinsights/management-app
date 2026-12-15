import { afterEach, beforeEach, describe, expect, it, restoreRealTimers, vi } from '@/tests/unit.helpers'
import { lexicalJson } from '@/lib/lexical'
import {
    MAX_RESEARCH_WORK,
    PROFILE_LIMITS,
    PROFILE_REQUIRED_ERRORS,
    PROFILE_URL_ERROR,
    overProfileLimitError,
    profileSchema,
    type ProfileValues,
} from '@/schema/researcher-profile'

const validProfile: ProfileValues = {
    email: '',
    affiliations: [{ affiliation: 'Rice University', position: 'Research Scientist', profileUrl: '' }],
    degree: 'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
    isCurrentlyPursuing: false,
    expectedCompletionYear: null,
    educationInstitution: 'Rice University',
    fieldOfStudy: 'Learning Sciences',
    professionalBackgroundUrl: 'https://orcid.org/0000-0000-0000-0000',
    researchWork: [],
    additionalDetails: '',
}

const errorsFor = (overrides: Partial<ProfileValues>) => {
    const result = profileSchema.safeParse({ ...validProfile, ...overrides })
    if (result.success) return {}
    return Object.fromEntries(result.error.issues.map((issue) => [issue.path.join('.'), issue.message]))
}

const withAffiliation = (overrides: Partial<ProfileValues['affiliations'][number]>) => ({
    affiliations: [{ ...validProfile.affiliations[0], ...overrides }],
})

describe('profileSchema', () => {
    it('accepts a profile with only the required fields', () => {
        expect(errorsFor({})).toEqual({})
    })

    it.each([
        ['affiliations.0.affiliation', withAffiliation({ affiliation: '' }), PROFILE_REQUIRED_ERRORS.affiliation],
        ['affiliations.0.position', withAffiliation({ position: '   ' }), PROFILE_REQUIRED_ERRORS.position],
        ['degree', { degree: '' }, PROFILE_REQUIRED_ERRORS.degree],
        ['educationInstitution', { educationInstitution: '' }, PROFILE_REQUIRED_ERRORS.educationInstitution],
        ['fieldOfStudy', { fieldOfStudy: ' ' }, PROFILE_REQUIRED_ERRORS.fieldOfStudy],
        [
            'professionalBackgroundUrl',
            { professionalBackgroundUrl: '  ' },
            PROFILE_REQUIRED_ERRORS.professionalBackgroundUrl,
        ],
    ])('reports %s as required when blank', (path, overrides, message) => {
        expect(errorsFor(overrides)).toEqual({ [path]: message })
    })

    it('requires at least one affiliation', () => {
        expect(errorsFor({ affiliations: [] })).toEqual({ affiliations: PROFILE_REQUIRED_ERRORS.affiliation })
    })

    it('rejects a degree that is not in the list', () => {
        expect(errorsFor({ degree: 'MBA' })).toEqual({ degree: PROFILE_REQUIRED_ERRORS.degree })
    })

    it.each([
        ['affiliations.0.affiliation', PROFILE_LIMITS.affiliation, (v: string) => withAffiliation({ affiliation: v })],
        ['affiliations.0.position', PROFILE_LIMITS.position, (v: string) => withAffiliation({ position: v })],
        ['educationInstitution', PROFILE_LIMITS.educationInstitution, (v: string) => ({ educationInstitution: v })],
        ['fieldOfStudy', PROFILE_LIMITS.fieldOfStudy, (v: string) => ({ fieldOfStudy: v })],
        [
            'researchWork.0.description',
            PROFILE_LIMITS.researchWorkDescription,
            (v: string) => ({ researchWork: [{ description: v, url: 'https://example.com/paper' }] }),
        ],
        ['additionalDetails', PROFILE_LIMITS.additionalDetails, (v: string) => ({ additionalDetails: lexicalJson(v) })],
    ])('holds %s to %i characters', (path, max, build) => {
        expect(errorsFor(build('x'.repeat(max)))).toEqual({})
        expect(errorsFor(build('x'.repeat(max + 1)))).toEqual({ [path]: overProfileLimitError(max) })
    })

    it('does not count surrounding spaces toward a limit', () => {
        const padded = `  ${'x'.repeat(PROFILE_LIMITS.fieldOfStudy)}  `
        expect(errorsFor({ fieldOfStudy: padded })).toEqual({})
    })

    it('reports a malformed URL as invalid, not as required', () => {
        expect(errorsFor({ professionalBackgroundUrl: 'orcid.org/me' })).toEqual({
            professionalBackgroundUrl: PROFILE_URL_ERROR,
        })
        expect(errorsFor(withAffiliation({ profileUrl: 'javascript:alert(1)' }))).toEqual({
            'affiliations.0.profileUrl': PROFILE_URL_ERROR,
        })
    })

    it('puts no length limit on a URL', () => {
        const longUrl = `https://example.com/${'a'.repeat(500)}`
        expect(errorsFor({ professionalBackgroundUrl: longUrl })).toEqual({})
    })

    it('rejects additional details that are not Lexical', () => {
        expect(Object.keys(errorsFor({ additionalDetails: 'Plain text' }))).toEqual(['additionalDetails'])
    })

    describe('expected completion year', () => {
        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2026-06-15T12:00:00'))
        })
        afterEach(restoreRealTimers)

        it('is required while the degree is being pursued', () => {
            expect(errorsFor({ isCurrentlyPursuing: true })).toEqual({
                expectedCompletionYear: PROFILE_REQUIRED_ERRORS.expectedCompletionYear,
            })
        })

        it.each([2026, 2036])('accepts %i, from this year to ten years ahead', (year) => {
            expect(errorsFor({ isCurrentlyPursuing: true, expectedCompletionYear: year })).toEqual({})
        })

        it.each([2025, 2037])('reports %i as not chosen, since the list does not offer it', (year) => {
            expect(errorsFor({ isCurrentlyPursuing: true, expectedCompletionYear: year })).toEqual({
                expectedCompletionYear: PROFILE_REQUIRED_ERRORS.expectedCompletionYear,
            })
        })

        it('ignores a year outside the list while the field is hidden', () => {
            expect(errorsFor({ isCurrentlyPursuing: false, expectedCompletionYear: 2020 })).toEqual({})
        })
    })

    describe('research work', () => {
        it('accepts an entry with both fields empty', () => {
            expect(errorsFor({ researchWork: [{ description: '', url: ' ' }] })).toEqual({})
        })

        it('asks for a link when only the description is filled', () => {
            expect(errorsFor({ researchWork: [{ description: 'Conference poster', url: '' }] })).toEqual({
                'researchWork.0.url': PROFILE_REQUIRED_ERRORS.researchWorkUrl,
            })
        })

        it('asks for a description when only the link is filled', () => {
            expect(errorsFor({ researchWork: [{ description: '', url: 'https://example.com/poster' }] })).toEqual({
                'researchWork.0.description': PROFILE_REQUIRED_ERRORS.researchWorkDescription,
            })
        })

        it('rejects a malformed link', () => {
            expect(errorsFor({ researchWork: [{ description: 'Poster', url: 'example.com' }] })).toEqual({
                'researchWork.0.url': PROFILE_URL_ERROR,
            })
        })

        it(`accepts at most ${MAX_RESEARCH_WORK} entries`, () => {
            const entry = { description: 'Paper', url: 'https://example.com/paper' }
            const entries = (count: number) => ({ researchWork: Array.from({ length: count }, () => entry) })

            expect(errorsFor(entries(MAX_RESEARCH_WORK))).toEqual({})
            expect(Object.keys(errorsFor(entries(MAX_RESEARCH_WORK + 1)))).toEqual(['researchWork'])
        })
    })
})
