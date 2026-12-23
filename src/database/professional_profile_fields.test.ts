import { db, describe, expect, insertTestOrg, insertTestUser, it } from '@/tests/unit.helpers'
import type { Kysely } from 'kysely'
import { DEGREE_OPTIONS } from '@/lib/degree-options'
import { DEGREE_REMAP, carryOverProfileData } from './migrations/1797249472000_professional_profile_fields'

const carryOver = () => carryOverProfileData(db as unknown as Kysely<unknown>)

// A profile as the four-card page left it.
async function insertOldProfile(values: {
    educationDegree?: string
    detailedPublicationsUrl?: string
    featuredPublicationsUrls?: string[]
}) {
    const { user } = await insertTestUser({ org: await insertTestOrg() })
    await db
        .insertInto('researcherProfile')
        .values({ userId: user.id, researchInterests: ['learning analytics'], ...values })
        .execute()
    return user.id
}

const profileOf = (userId: string) =>
    db
        .selectFrom('researcherProfile')
        .select([
            'educationDegree',
            'professionalBackgroundUrl',
            'detailedPublicationsUrl',
            'researchInterests',
            'savedAt',
        ])
        .where('userId', '=', userId)
        .executeTakeFirstOrThrow()

const researchWorkOf = (userId: string) =>
    db
        .selectFrom('researcherResearchWork')
        .select(['description', 'url', 'sortOrder'])
        .where('userId', '=', userId)
        .orderBy('sortOrder')
        .execute()

describe('professional_profile_fields migration', () => {
    it('remaps only to degrees the app still offers', () => {
        for (const degree of Object.values(DEGREE_REMAP)) expect(DEGREE_OPTIONS).toContain(degree)
    })

    it.each(Object.entries(DEGREE_REMAP))('remaps the old degree %s', async (from, to) => {
        const userId = await insertOldProfile({ educationDegree: from })

        await carryOver()

        expect((await profileOf(userId)).educationDegree).toBe(to)
    })

    it('leaves a degree that kept its label', async () => {
        const userId = await insertOldProfile({ educationDegree: 'Associate degree' })

        await carryOver()

        expect((await profileOf(userId)).educationDegree).toBe('Associate degree')
    })

    it('copies the publications URL into professional background and keeps the old column', async () => {
        const userId = await insertOldProfile({ detailedPublicationsUrl: 'https://scholar.example.com/me' })

        await carryOver()

        const profile = await profileOf(userId)
        expect(profile.professionalBackgroundUrl).toBe('https://scholar.example.com/me')
        expect(profile.detailedPublicationsUrl).toBe('https://scholar.example.com/me')
        expect(profile.researchInterests).toEqual(['learning analytics'])
    })

    it('turns featured publications into research work rows in order, without a description', async () => {
        const userId = await insertOldProfile({
            featuredPublicationsUrls: ['https://example.com/first', '', 'https://example.com/second'],
        })

        await carryOver()

        expect(await researchWorkOf(userId)).toEqual([
            { description: '', url: 'https://example.com/first', sortOrder: 0 },
            { description: '', url: 'https://example.com/second', sortOrder: 2 },
        ])
    })

    it('leaves the profile unsaved', async () => {
        const userId = await insertOldProfile({
            detailedPublicationsUrl: 'https://scholar.example.com/me',
            featuredPublicationsUrls: ['https://example.com/first'],
        })

        await carryOver()

        expect((await profileOf(userId)).savedAt).toBeNull()
    })
})
