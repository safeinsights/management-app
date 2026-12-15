import { describe, it, expect, vi } from 'vitest'
import { db } from '@/database'
import logger from '@/lib/logger'
import { isActionError } from '@/lib/errors'
import {
    mockSessionWithTestData,
    insertTestStudyJobData,
    insertTestResearcherProfile,
    insertTestOrg,
    insertTestUser,
    mockClerkSession,
    faker,
} from '@/tests/unit.helpers'
import { clerkClient } from '@clerk/nextjs/server'
import { lexicalJson } from '@/lib/lexical'
import {
    PROFILE_EMAIL_TAKEN_ERROR,
    PROFILE_EMAIL_UNVERIFIED_ERROR,
    PROFILE_REQUIRED_ERRORS,
    type ProfileValues,
} from '@/schema/researcher-profile'
import {
    getProfessionalProfileAction,
    saveResearcherProfileAction,
    updatePersonalInfoAction,
    updateEducationAction,
    updatePositionsAction,
    updateResearchDetailsAction,
    getResearcherProfileByUserIdAction,
} from './researcher-profile.actions'
import { updateClerkUserName } from '@/server/clerk'

const validProfile: ProfileValues = {
    email: '',
    affiliations: [
        { affiliation: 'Rice University', position: 'Research Scientist', profileUrl: 'https://rice.edu/me' },
        { affiliation: 'OpenStax', position: 'Advisor', profileUrl: '' },
    ],
    degree: 'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
    isCurrentlyPursuing: false,
    expectedCompletionYear: null,
    educationInstitution: 'Rice University',
    fieldOfStudy: 'Learning Sciences',
    professionalBackgroundUrl: 'https://orcid.org/0000-0000-0000-0000',
    researchWork: [{ description: 'A study of highlighting', url: 'https://example.org/highlighting' }],
    additionalDetails: lexicalJson('Open to collaboration'),
}

const savedProfileFor = (userId: string) =>
    db
        .selectFrom('researcherProfile')
        .select([
            'educationInstitution',
            'educationDegree',
            'educationFieldOfStudy',
            'educationIsCurrentlyPursuing',
            'educationExpectedCompletionYear',
            'professionalBackgroundUrl',
            'additionalDetails',
            'savedAt',
        ])
        .where('userId', '=', userId)
        .executeTakeFirst()

const affiliationsFor = (userId: string) =>
    db
        .selectFrom('researcherPosition')
        .select(['affiliation', 'position', 'profileUrl', 'sortOrder'])
        .where('userId', '=', userId)
        .orderBy('sortOrder')
        .execute()

const researchWorkFor = (userId: string) =>
    db
        .selectFrom('researcherResearchWork')
        .select(['description', 'url', 'sortOrder'])
        .where('userId', '=', userId)
        .orderBy('sortOrder')
        .execute()

const profileAuditRowsFor = (userId: string) =>
    db
        .selectFrom('audit')
        .select('id')
        .where('recordId', '=', userId)
        .where('recordType', '=', 'USER')
        .where('eventType', '=', 'UPDATED')
        .execute()

const emailFor = async (userId: string) =>
    (await db.selectFrom('user').select('email').where('id', '=', userId).executeTakeFirstOrThrow()).email

const mockClerkEmails = async (
    emails: Array<{ emailAddress: string; verified?: boolean }>,
    primary = emails[0].emailAddress,
) => {
    const client = await clerkClient()
    vi.mocked(client.users.getUser).mockResolvedValue({
        emailAddresses: emails.map(({ emailAddress, verified = true }) => ({
            id: `id-${emailAddress}`,
            emailAddress,
            verification: { status: verified ? 'verified' : 'unverified' },
        })),
        primaryEmailAddressId: `id-${primary}`,
    } as never)
    return client
}

describe('researcher-profile.actions', () => {
    describe('saveResearcherProfileAction', () => {
        it('saves the whole profile, marks it saved and writes an audit row', async () => {
            const { user } = await mockSessionWithTestData()
            expect(await savedProfileFor(user.id)).toBeUndefined()

            const result = await saveResearcherProfileAction(validProfile)

            expect(isActionError(result)).toBe(false)
            expect(await savedProfileFor(user.id)).toEqual({
                educationInstitution: 'Rice University',
                educationDegree: 'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
                educationFieldOfStudy: 'Learning Sciences',
                educationIsCurrentlyPursuing: false,
                educationExpectedCompletionYear: null,
                professionalBackgroundUrl: 'https://orcid.org/0000-0000-0000-0000',
                additionalDetails: JSON.parse(validProfile.additionalDetails),
                savedAt: expect.any(Date),
            })
            expect(await affiliationsFor(user.id)).toEqual([
                {
                    affiliation: 'Rice University',
                    position: 'Research Scientist',
                    profileUrl: 'https://rice.edu/me',
                    sortOrder: 0,
                },
                { affiliation: 'OpenStax', position: 'Advisor', profileUrl: null, sortOrder: 1 },
            ])
            expect(await researchWorkFor(user.id)).toEqual([
                { description: 'A study of highlighting', url: 'https://example.org/highlighting', sortOrder: 0 },
            ])
            expect(await profileAuditRowsFor(user.id)).toHaveLength(1)
        })

        it('keeps the old page data on a carried-over profile and marks it saved', async () => {
            const { user } = await mockSessionWithTestData()
            await insertTestResearcherProfile({
                userId: user.id,
                positions: [{ affiliation: 'Old U', position: 'Postdoc' }],
                researchDetails: { interests: ['AI'] },
            })
            expect((await savedProfileFor(user.id))?.savedAt).toBeNull()

            await saveResearcherProfileAction(validProfile)

            expect((await savedProfileFor(user.id))?.savedAt).toBeInstanceOf(Date)
            expect(await affiliationsFor(user.id)).toHaveLength(2)
            const { researchInterests } = await db
                .selectFrom('researcherProfile')
                .select('researchInterests')
                .where('userId', '=', user.id)
                .executeTakeFirstOrThrow()
            expect(researchInterests).toEqual(['AI'])
        })

        it('replaces the rows of an earlier save and drops an empty research work entry', async () => {
            const { user } = await mockSessionWithTestData()
            await saveResearcherProfileAction(validProfile)

            const year = new Date().getFullYear() + 1
            await saveResearcherProfileAction({
                ...validProfile,
                affiliations: [{ affiliation: 'MIT', position: 'Professor', profileUrl: '' }],
                isCurrentlyPursuing: true,
                expectedCompletionYear: year,
                researchWork: [
                    { description: '', url: '' },
                    { description: 'Second paper', url: 'https://example.org/second' },
                ],
                additionalDetails: '',
            })

            expect(await savedProfileFor(user.id)).toMatchObject({
                educationIsCurrentlyPursuing: true,
                educationExpectedCompletionYear: year,
                additionalDetails: null,
            })
            expect(await affiliationsFor(user.id)).toEqual([
                { affiliation: 'MIT', position: 'Professor', profileUrl: null, sortOrder: 0 },
            ])
            expect(await researchWorkFor(user.id)).toEqual([
                { description: 'Second paper', url: 'https://example.org/second', sortOrder: 0 },
            ])
            expect(await profileAuditRowsFor(user.id)).toHaveLength(2)
        })

        it('does not keep a completion year for a degree that is no longer being pursued', async () => {
            const { user } = await mockSessionWithTestData()

            await saveResearcherProfileAction({
                ...validProfile,
                isCurrentlyPursuing: false,
                expectedCompletionYear: new Date().getFullYear(),
            })

            expect((await savedProfileFor(user.id))?.educationExpectedCompletionYear).toBeNull()
        })

        it.each([
            [
                'cleared in the editor',
                JSON.stringify({ root: { type: 'root', children: [{ type: 'paragraph', children: [] }] } }),
            ],
            ['only spaces', lexicalJson('   ')],
        ])('stores no additional details when they are %s', async (_case, additionalDetails) => {
            const { user } = await mockSessionWithTestData()

            const result = await saveResearcherProfileAction({ ...validProfile, additionalDetails })

            expect(isActionError(result)).toBe(false)
            expect((await savedProfileFor(user.id))?.additionalDetails).toBeNull()
        })

        it('writes nothing when validation fails', async () => {
            const { user } = await mockSessionWithTestData()

            const result = await saveResearcherProfileAction({ ...validProfile, fieldOfStudy: ' ' })

            expect(isActionError(result)).toBe(true)
            expect(await savedProfileFor(user.id)).toBeUndefined()
            expect(await affiliationsFor(user.id)).toEqual([])
            expect(await researchWorkFor(user.id)).toEqual([])
            expect(await profileAuditRowsFor(user.id)).toEqual([])
        })

        it('saves without an email choice when the account has one verified address', async () => {
            const { user } = await mockSessionWithTestData()
            const client = await mockClerkEmails([
                { emailAddress: user.email! },
                { emailAddress: 'pending@example.org', verified: false },
            ])

            const result = await saveResearcherProfileAction(validProfile)

            expect(isActionError(result)).toBe(false)
            expect(client.users.updateUser).not.toHaveBeenCalled()
            expect(await emailFor(user.id)).toBe(user.email)
        })

        it('copies the only verified address into user.email when the two differ', async () => {
            const { user } = await mockSessionWithTestData()
            const client = await mockClerkEmails([{ emailAddress: 'replacement@example.org' }])

            const result = await saveResearcherProfileAction(validProfile)

            expect(isActionError(result)).toBe(false)
            expect(client.users.updateUser).not.toHaveBeenCalled()
            expect(await emailFor(user.id)).toBe('replacement@example.org')
        })

        it('requires an email choice when the account has several verified addresses', async () => {
            const { user } = await mockSessionWithTestData()
            await mockClerkEmails([{ emailAddress: user.email! }, { emailAddress: 'second@example.org' }])

            const result = await saveResearcherProfileAction(validProfile)

            expect(result).toEqual({ error: { email: PROFILE_REQUIRED_ERRORS.email } })
            expect(await savedProfileFor(user.id)).toBeUndefined()
        })

        it.each([
            ['is not on the account', 'stranger@example.org'],
            ['is on the account but unverified', 'pending@example.org'],
        ])('rejects an email that %s', async (_case, email) => {
            const { user } = await mockSessionWithTestData()
            const client = await mockClerkEmails([
                { emailAddress: user.email! },
                { emailAddress: 'pending@example.org', verified: false },
            ])

            const result = await saveResearcherProfileAction({ ...validProfile, email })

            expect(result).toEqual({ error: { email: PROFILE_EMAIL_UNVERIFIED_ERROR } })
            expect(client.users.updateUser).not.toHaveBeenCalled()
            expect(await savedProfileFor(user.id)).toBeUndefined()
            expect(await emailFor(user.id)).toBe(user.email)
        })

        it('rejects an email that another user still holds, whatever its case', async () => {
            const { user } = await mockSessionWithTestData()
            const { user: otherUser } = await insertTestUser({ org: await insertTestOrg() })
            await db.updateTable('user').set({ email: 'Taken@example.org' }).where('id', '=', otherUser.id).execute()
            const client = await mockClerkEmails([{ emailAddress: user.email! }, { emailAddress: 'taken@example.org' }])

            const result = await saveResearcherProfileAction({ ...validProfile, email: 'taken@example.org' })

            expect(result).toEqual({ error: { email: PROFILE_EMAIL_TAKEN_ERROR } })
            expect(client.users.updateUser).not.toHaveBeenCalled()
            expect(await savedProfileFor(user.id)).toBeUndefined()
            expect(await emailFor(user.id)).toBe(user.email)
            expect(await profileAuditRowsFor(user.id)).toEqual([])
        })

        it('makes the chosen verified address the primary one', async () => {
            const { user } = await mockSessionWithTestData()
            const client = await mockClerkEmails([
                { emailAddress: user.email! },
                { emailAddress: 'second@example.org' },
            ])

            const result = await saveResearcherProfileAction({ ...validProfile, email: 'second@example.org' })

            expect(isActionError(result)).toBe(false)
            expect(client.users.updateUser).toHaveBeenCalledWith(user.clerkId, {
                primaryEmailAddressID: 'id-second@example.org',
            })
            expect(await emailFor(user.id)).toBe('second@example.org')
        })

        it('leaves Clerk alone when the chosen address is already the primary one', async () => {
            const { user } = await mockSessionWithTestData()
            const client = await mockClerkEmails([
                { emailAddress: user.email! },
                { emailAddress: 'second@example.org' },
            ])

            await saveResearcherProfileAction({ ...validProfile, email: user.email! })

            expect(client.users.updateUser).not.toHaveBeenCalled()
            expect((await savedProfileFor(user.id))?.savedAt).toBeInstanceOf(Date)
        })

        it('sets the Clerk primary when only user.email still shows the chosen address', async () => {
            const { user } = await mockSessionWithTestData()
            const client = await mockClerkEmails(
                [{ emailAddress: user.email! }, { emailAddress: 'second@example.org' }],
                'second@example.org',
            )

            await saveResearcherProfileAction({ ...validProfile, email: user.email! })

            expect(client.users.updateUser).toHaveBeenCalledWith(user.clerkId, {
                primaryEmailAddressID: `id-${user.email}`,
            })
            expect(await emailFor(user.id)).toBe(user.email)
        })

        it('copies a primary already chosen in Clerk into user.email', async () => {
            const { user } = await mockSessionWithTestData()
            const client = await mockClerkEmails(
                [{ emailAddress: user.email! }, { emailAddress: 'second@example.org' }],
                'second@example.org',
            )

            await saveResearcherProfileAction({ ...validProfile, email: 'second@example.org' })

            expect(client.users.updateUser).not.toHaveBeenCalled()
            expect(await emailFor(user.id)).toBe('second@example.org')
        })

        it('saves nothing when Clerk refuses the new primary address', async () => {
            const { user } = await mockSessionWithTestData()
            const client = await mockClerkEmails([
                { emailAddress: user.email! },
                { emailAddress: 'second@example.org' },
            ])
            vi.mocked(client.users.updateUser).mockRejectedValueOnce(new Error('Clerk error'))
            vi.spyOn(logger, 'error').mockImplementation(() => undefined)

            const result = await saveResearcherProfileAction({ ...validProfile, email: 'second@example.org' })

            expect(isActionError(result)).toBe(true)
            expect(await savedProfileFor(user.id)).toBeUndefined()
            expect(await emailFor(user.id)).toBe(user.email)
            expect(await profileAuditRowsFor(user.id)).toEqual([])
        })
    })

    describe('getProfessionalProfileAction', () => {
        it('returns no profile, and creates none, before the first save', async () => {
            const { user } = await mockSessionWithTestData()

            const result = await getProfessionalProfileAction()

            expect(result).toMatchObject({
                user: { id: user.id },
                primaryEmail: user.email,
                profile: null,
                affiliations: [],
                researchWork: [],
            })
            expect(await savedProfileFor(user.id)).toBeUndefined()
        })

        it('returns the saved profile and only the verified addresses', async () => {
            const { user } = await mockSessionWithTestData()
            await mockClerkEmails([
                { emailAddress: user.email! },
                { emailAddress: 'pending@example.org', verified: false },
            ])
            await saveResearcherProfileAction(validProfile)

            const result = await getProfessionalProfileAction()

            expect(result).toMatchObject({
                verifiedEmails: [user.email],
                profile: {
                    educationDegree: 'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
                    professionalBackgroundUrl: 'https://orcid.org/0000-0000-0000-0000',
                    additionalDetails: JSON.parse(validProfile.additionalDetails),
                    savedAt: expect.any(Date),
                },
                affiliations: [{ affiliation: 'Rice University' }, { affiliation: 'OpenStax' }],
                researchWork: [{ description: 'A study of highlighting', url: 'https://example.org/highlighting' }],
            })
        })

        it('returns a carried-over profile as not yet saved', async () => {
            const { user } = await mockSessionWithTestData()
            await insertTestResearcherProfile({
                userId: user.id,
                education: { institution: 'MIT', degree: 'Other', fieldOfStudy: 'CS' },
            })

            const result = await getProfessionalProfileAction()

            expect(result).toMatchObject({ profile: { educationInstitution: 'MIT', savedAt: null } })
        })

        it('returns the Clerk primary address when user.email has not caught up', async () => {
            const { user } = await mockSessionWithTestData()
            await mockClerkEmails(
                [{ emailAddress: user.email! }, { emailAddress: 'second@example.org' }],
                'second@example.org',
            )

            const result = await getProfessionalProfileAction()

            expect(result).toMatchObject({ primaryEmail: 'second@example.org' })
        })
    })

    describe('updatePersonalInfoAction', () => {
        it('should not update DB if Clerk update fails', async () => {
            const { user } = await mockSessionWithTestData()
            const originalFirstName = user.firstName
            const originalLastName = user.lastName

            vi.mocked(updateClerkUserName).mockRejectedValueOnce(new Error('Clerk error'))

            const result = await updatePersonalInfoAction({ firstName: 'Jane', lastName: 'Smith' })

            expect(updateClerkUserName).toHaveBeenCalledWith(user.id, 'Jane', 'Smith')

            const dbUser = await db
                .selectFrom('user')
                .select(['firstName', 'lastName'])
                .where('id', '=', user.id)
                .executeTakeFirstOrThrow()

            expect(dbUser.firstName).toBe(originalFirstName)
            expect(dbUser.lastName).toBe(originalLastName)
            expect(result).toHaveProperty('error')
        })

        it('should update DB after Clerk succeeds', async () => {
            const { user } = await mockSessionWithTestData()

            vi.mocked(updateClerkUserName).mockResolvedValueOnce(undefined)

            const result = await updatePersonalInfoAction({ firstName: 'Jane', lastName: 'Smith' })

            expect(updateClerkUserName).toHaveBeenCalledWith(user.id, 'Jane', 'Smith')

            const dbUser = await db
                .selectFrom('user')
                .select(['firstName', 'lastName'])
                .where('id', '=', user.id)
                .executeTakeFirstOrThrow()

            expect(dbUser.firstName).toBe('Jane')
            expect(dbUser.lastName).toBe('Smith')
            expect(result).toEqual({ success: true })
        })
    })

    describe('updateEducationAction', () => {
        it('creates the profile row when the user has none', async () => {
            const { user } = await mockSessionWithTestData()

            const result = await updateEducationAction({
                educationalInstitution: 'Rice University',
                degree: 'Ph.D.',
                fieldOfStudy: 'Statistics',
                isCurrentlyPursuing: true,
            })

            expect(result).toEqual({ success: true })
            const profile = await db
                .selectFrom('researcherProfile')
                .select([
                    'educationInstitution',
                    'educationDegree',
                    'educationFieldOfStudy',
                    'educationIsCurrentlyPursuing',
                ])
                .where('userId', '=', user.id)
                .executeTakeFirstOrThrow()
            expect(profile).toEqual({
                educationInstitution: 'Rice University',
                educationDegree: 'Ph.D.',
                educationFieldOfStudy: 'Statistics',
                educationIsCurrentlyPursuing: true,
            })
        })

        it('rejects a blank required field without writing', async () => {
            const { user } = await mockSessionWithTestData()
            await insertTestResearcherProfile({
                userId: user.id,
                education: { institution: 'MIT', degree: 'Ph.D.', fieldOfStudy: 'CS' },
            })

            const result = await updateEducationAction({
                educationalInstitution: ' ',
                degree: 'M.S.',
                fieldOfStudy: 'Math',
                isCurrentlyPursuing: false,
            })

            expect(isActionError(result)).toBe(true)
            const profile = await db
                .selectFrom('researcherProfile')
                .select('educationDegree')
                .where('userId', '=', user.id)
                .executeTakeFirstOrThrow()
            expect(profile.educationDegree).toBe('Ph.D.')
        })
    })

    describe('updatePositionsAction', () => {
        const positionsFor = (userId: string) =>
            db
                .selectFrom('researcherPosition')
                .select(['affiliation', 'position', 'profileUrl', 'sortOrder'])
                .where('userId', '=', userId)
                .orderBy('sortOrder')
                .execute()

        it('replaces existing positions in submitted order and stores a blank url as null', async () => {
            const { user } = await mockSessionWithTestData()
            await insertTestResearcherProfile({
                userId: user.id,
                positions: [{ affiliation: 'Old U', position: 'Postdoc' }],
            })

            const result = await updatePositionsAction({
                positions: [
                    { affiliation: 'Rice', position: 'Professor', profileUrl: 'https://rice.edu/prof' },
                    { affiliation: 'OpenStax', position: 'Advisor', profileUrl: '' },
                ],
            })

            expect(result).toEqual({ success: true })
            expect(await positionsFor(user.id)).toEqual([
                { affiliation: 'Rice', position: 'Professor', profileUrl: 'https://rice.edu/prof', sortOrder: 0 },
                { affiliation: 'OpenStax', position: 'Advisor', profileUrl: null, sortOrder: 1 },
            ])
        })

        it('removes every position when given an empty list', async () => {
            const { user } = await mockSessionWithTestData()
            await insertTestResearcherProfile({
                userId: user.id,
                positions: [{ affiliation: 'MIT', position: 'Professor' }],
            })

            const result = await updatePositionsAction({ positions: [] })

            expect(result).toEqual({ success: true })
            expect(await positionsFor(user.id)).toEqual([])
        })
    })

    describe('updateResearchDetailsAction', () => {
        it('creates the profile row and saves the research details', async () => {
            const { user } = await mockSessionWithTestData()

            const result = await updateResearchDetailsAction({
                researchInterests: ['Learning analytics', 'Causal inference'],
                detailedPublicationsUrl: 'https://scholar.example.com/me',
                featuredPublicationsUrls: ['https://example.com/paper-1'],
            })

            expect(result).toEqual({ success: true })
            const profile = await db
                .selectFrom('researcherProfile')
                .select(['researchInterests', 'detailedPublicationsUrl', 'featuredPublicationsUrls'])
                .where('userId', '=', user.id)
                .executeTakeFirstOrThrow()
            expect(profile).toEqual({
                researchInterests: ['Learning analytics', 'Causal inference'],
                detailedPublicationsUrl: 'https://scholar.example.com/me',
                featuredPublicationsUrls: ['https://example.com/paper-1'],
            })
        })

        it('rejects more than five research interests', async () => {
            await mockSessionWithTestData()

            const result = await updateResearchDetailsAction({
                researchInterests: ['a', 'b', 'c', 'd', 'e', 'f'],
                detailedPublicationsUrl: 'https://scholar.example.com/me',
                featuredPublicationsUrls: [],
            })

            expect(isActionError(result)).toBe(true)
        })
    })

    describe('getResearcherProfileByUserIdAction', () => {
        it('returns user, profile, and positions data for valid userId', async () => {
            const { org, user } = await mockSessionWithTestData({ isAdmin: true, orgType: 'enclave' })
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

            await insertTestResearcherProfile({
                userId: user.id,
                education: { institution: 'MIT', degree: 'Ph.D.', fieldOfStudy: 'CS' },
                positions: [{ affiliation: 'MIT', position: 'Professor' }],
                researchDetails: { interests: ['AI', 'ML'] },
            })

            const result = await getResearcherProfileByUserIdAction({ userId: user.id, studyId: study.id })

            expect(result).not.toBeNull()
            expect(isActionError(result)).toBe(false)
            expect(result).toMatchObject({
                user: {
                    id: user.id,
                    firstName: user.firstName,
                    lastName: user.lastName,
                },
                profile: {
                    userId: user.id,
                    educationDegree: 'Ph.D.',
                    researchInterests: ['AI', 'ML'],
                },
                positions: [
                    expect.objectContaining({
                        affiliation: 'MIT',
                        position: 'Professor',
                    }),
                ],
            })
        })

        it('returns the new profile fields and research work', async () => {
            const { org, user } = await mockSessionWithTestData({ isAdmin: true, orgType: 'enclave' })
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id })
            await saveResearcherProfileAction(validProfile)

            const result = await getResearcherProfileByUserIdAction({ userId: user.id, studyId: study.id })

            expect(result).toMatchObject({
                profile: {
                    professionalBackgroundUrl: 'https://orcid.org/0000-0000-0000-0000',
                    additionalDetails: JSON.parse(validProfile.additionalDetails),
                    savedAt: expect.any(Date),
                },
                researchWork: [{ description: 'A study of highlighting', url: 'https://example.org/highlighting' }],
            })
        })

        it('denies an unknown userId instead of confirming the account does not exist', async () => {
            const { org, user } = await mockSessionWithTestData({ isAdmin: true, orgType: 'enclave' })
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

            const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined)
            const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
            const result = await getResearcherProfileByUserIdAction({
                userId: faker.string.uuid(),
                studyId: study.id,
            })

            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
            // Must not take the throwing branch, or an attacker iterating user ids creates one
            // Sentry issue per guess.
            expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('is not associated with study'))
            expect(errorSpy).not.toHaveBeenCalled()
        })

        it('denies a userId that is unrelated to the study', async () => {
            const { org, user } = await mockSessionWithTestData({ isAdmin: true, orgType: 'enclave' })
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

            const otherOrg = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
            const { user: unrelatedUser } = await insertTestUser({ org: otherOrg })
            await insertTestResearcherProfile({
                userId: unrelatedUser.id,
                education: { institution: 'Stanford', degree: 'Ph.D.', fieldOfStudy: 'Physics' },
            })

            vi.spyOn(logger, 'info').mockImplementation(() => undefined)
            const result = await getResearcherProfileByUserIdAction({
                userId: unrelatedUser.id,
                studyId: study.id,
            })

            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
        })

        it('denies a member of the submitting org who is not named on the study', async () => {
            const { org, user } = await mockSessionWithTestData({ isAdmin: true, orgType: 'enclave' })
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

            const { user: labMate } = await insertTestUser({ org })

            vi.spyOn(logger, 'info').mockImplementation(() => undefined)
            const result = await getResearcherProfileByUserIdAction({ userId: labMate.id, studyId: study.id })

            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
        })

        it('allows the study principal investigator', async () => {
            const { org, user } = await mockSessionWithTestData({ isAdmin: true, orgType: 'enclave' })
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

            const { user: piUser } = await insertTestUser({ org })
            await db.updateTable('study').set({ piUserId: piUser.id }).where('id', '=', study.id).execute()
            await insertTestResearcherProfile({
                userId: piUser.id,
                education: { institution: 'Rice', degree: 'Ph.D.', fieldOfStudy: 'Statistics' },
            })

            const result = await getResearcherProfileByUserIdAction({ userId: piUser.id, studyId: study.id })

            expect(isActionError(result)).toBe(false)
            expect(result).toMatchObject({
                user: { id: piUser.id, email: piUser.email },
                profile: { educationInstitution: 'Rice' },
            })
        })

        it('returns user with null profile when profile does not exist', async () => {
            const { org, user } = await mockSessionWithTestData({ isAdmin: true, orgType: 'enclave' })
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

            const result = await getResearcherProfileByUserIdAction({ userId: user.id, studyId: study.id })

            expect(result).toMatchObject({
                user: { id: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email },
                profile: null,
                positions: [],
            })
        })

        it('denies access for a user from a different org', async () => {
            const { org, user } = await mockSessionWithTestData({ isAdmin: true, orgType: 'enclave' })
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

            const otherOrg = await insertTestOrg()
            const { user: otherUser } = await insertTestUser({ org: otherOrg })
            mockClerkSession({
                clerkUserId: otherUser.clerkId,
                orgSlug: otherOrg.slug,
                userId: otherUser.id,
                orgId: otherOrg.id,
            })

            vi.spyOn(logger, 'error').mockImplementation(() => undefined)
            const result = await getResearcherProfileByUserIdAction({ userId: user.id, studyId: study.id })
            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
        })

        it('does not tell a caller without study access whether a userId is named on the study', async () => {
            const { org, user } = await mockSessionWithTestData({ isAdmin: true, orgType: 'enclave' })
            const { study } = await insertTestStudyJobData({ org, researcherId: user.id })

            const otherOrg = await insertTestOrg()
            const { user: outsider } = await insertTestUser({ org: otherOrg })
            mockClerkSession({
                clerkUserId: outsider.clerkId,
                orgSlug: otherOrg.slug,
                userId: outsider.id,
                orgId: otherOrg.id,
            })

            vi.spyOn(logger, 'error').mockImplementation(() => undefined)
            // Both guesses must give the same generic denial, or a caller could confirm who a
            // study's researcher or PI is.
            const correctGuess = await getResearcherProfileByUserIdAction({ userId: user.id, studyId: study.id })
            const wrongGuess = await getResearcherProfileByUserIdAction({
                userId: faker.string.uuid(),
                studyId: study.id,
            })

            for (const result of [correctGuess, wrongGuess]) {
                expect(result).toEqual({
                    error: { permission_denied: expect.stringContaining('cannot view Study') },
                })
                expect(JSON.stringify(result)).not.toContain('not associated')
            }
            // The denial echoes the ability args, so it must not carry the study's real ids.
            expect(JSON.stringify(wrongGuess)).not.toContain(user.id)
        })
    })
})
