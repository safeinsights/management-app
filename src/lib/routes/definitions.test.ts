import { describe, it, expect } from '@/tests/unit.helpers'
import { Routes, StudyNavSearchParams } from './definitions'

const params = { orgSlug: 'openstax-lab', studyId: '01a0011e-b0b2-7618-9ca5-5caa61bc30d3' }
const base = `/openstax-lab/study/${params.studyId}`

describe('study routes that carry a navigation origin', () => {
    it('stays a bare path without an origin', () => {
        expect(Routes.studySubmitted(params)).toBe(`${base}/submitted`)
    })

    it('appends the origin the researcher stepped back from', () => {
        expect(Routes.studySubmitted({ ...params, from: 'edit-code' })).toBe(`${base}/submitted?from=edit-code`)
    })

    it('reads only Edit code as an origin and drops anything else', () => {
        expect(StudyNavSearchParams.parse({ from: 'edit-code' })).toEqual({ from: 'edit-code' })
        expect(StudyNavSearchParams.parse({ from: 'dashboard' })).toEqual({ from: undefined })
        expect(StudyNavSearchParams.parse({ from: ['edit-code', 'edit-code'] })).toEqual({ from: undefined })
        expect(StudyNavSearchParams.parse({})).toEqual({ from: undefined })
    })
})
