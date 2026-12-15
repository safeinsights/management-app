'use server'

import { Action, ActionFailure, z } from '@/server/actions/action'
import { withStudyAccessSubject } from '@/server/actions/study-subject'
import { getClerkEmails, setClerkPrimaryEmail, updateClerkUserName } from '@/server/clerk'
import {
    PROFILE_EMAIL_TAKEN_ERROR,
    PROFILE_EMAIL_UNVERIFIED_ERROR,
    PROFILE_REQUIRED_ERRORS,
    positionSchema,
    educationSchema,
    personalInfoSchema,
    profileSchema,
    researchDetailsSchema,
} from '@/schema/researcher-profile'
import { type DBExecutor } from '@/database'
import { audit } from '@/server/events'
import { isPgUniqueViolation, throwNotFound } from '@/lib/errors'
import { hasLexicalContent } from '@/lib/lexical'
import logger from '@/lib/logger'

const PROFILE_COLUMNS = [
    'userId',
    'educationInstitution',
    'educationDegree',
    'educationFieldOfStudy',
    'educationIsCurrentlyPursuing',
    'educationExpectedCompletionYear',
    'professionalBackgroundUrl',
    'additionalDetails',
    'savedAt',
] as const

// Still shown by the Data Partner profile views.
const OLD_PROFILE_COLUMNS = ['researchInterests', 'detailedPublicationsUrl', 'featuredPublicationsUrls'] as const

const affiliationsFor = (db: DBExecutor, userId: string) =>
    db
        .selectFrom('researcherPosition')
        .select(['id', 'affiliation', 'position', 'profileUrl', 'sortOrder'])
        .where('userId', '=', userId)
        .orderBy('sortOrder', 'asc')
        .execute()

const researchWorkFor = (db: DBExecutor, userId: string) =>
    db
        .selectFrom('researcherResearchWork')
        .select(['id', 'description', 'url', 'sortOrder'])
        .where('userId', '=', userId)
        .orderBy('sortOrder', 'asc')
        .execute()

// Returns the address to make primary and which records still need it, or null when none is verified.
async function chosenPrimaryEmail(db: DBExecutor, userId: string, email: string) {
    const user = await db
        .selectFrom('user')
        .select(['clerkId', 'email'])
        .where('id', '=', userId)
        .executeTakeFirstOrThrow()
    const { verified, primaryEmailAddressId } = await getClerkEmails(user.clerkId)
    if (!email) {
        if (verified.length > 1) throw new ActionFailure({ email: PROFILE_REQUIRED_ERRORS.email })
        if (verified.length === 0) return null
    }
    const chosen = email ? verified.find(({ emailAddress }) => emailAddress === email) : verified[0]
    if (!chosen) throw new ActionFailure({ email: PROFILE_EMAIL_UNVERIFIED_ERROR })
    // user.email copies Clerk only at sign-in, so a change made in Settings can leave the two apart.
    return {
        ...chosen,
        clerkId: user.clerkId,
        updatesClerk: chosen.id !== primaryEmailAddressId,
        updatesUser: chosen.emailAddress !== user.email,
    }
}

export const getResearcherProfileAction = new Action('getResearcherProfileAction')
    .middleware(async ({ session }) => ({ id: session?.user.id }))
    .requireAbilityTo('update', 'User')
    .handler(async ({ session, db }) => {
        const userId = session.user.id

        await db
            .insertInto('researcherProfile')
            .values({ userId })
            .onConflict((oc) => oc.column('userId').doNothing())
            .execute()

        const user = await db
            .selectFrom('user')
            .select(['id', 'firstName', 'lastName', 'email'])
            .where('id', '=', userId)
            .executeTakeFirstOrThrow()

        const profile = await db
            .selectFrom('researcherProfile')
            .select([
                'userId',
                'educationInstitution',
                'educationDegree',
                'educationFieldOfStudy',
                'educationIsCurrentlyPursuing',
                'researchInterests',
                'detailedPublicationsUrl',
                'featuredPublicationsUrls',
            ])
            .where('userId', '=', userId)
            .executeTakeFirstOrThrow()

        const positions = await db
            .selectFrom('researcherPosition')
            .select(['id', 'affiliation', 'position', 'profileUrl', 'sortOrder'])
            .where('userId', '=', userId)
            .orderBy('sortOrder', 'asc')
            .execute()

        return {
            user,
            profile,
            positions,
        }
    })

export const getProfessionalProfileAction = new Action('getProfessionalProfileAction')
    .middleware(async ({ session }) => ({ id: session?.user.id }))
    .requireAbilityTo('update', 'User')
    .handler(async ({ session, db }) => {
        const userId = session.user.id

        const { clerkId, ...user } = await db
            .selectFrom('user')
            .select(['id', 'firstName', 'lastName', 'clerkId'])
            .where('id', '=', userId)
            .executeTakeFirstOrThrow()

        const profile = await db
            .selectFrom('researcherProfile')
            .select(PROFILE_COLUMNS)
            .where('userId', '=', userId)
            .executeTakeFirst()

        const { verified, primaryEmailAddressId } = await getClerkEmails(clerkId)

        return {
            user,
            verifiedEmails: verified.map(({ emailAddress }) => emailAddress),
            primaryEmail: verified.find(({ id }) => id === primaryEmailAddressId)?.emailAddress ?? null,
            profile: profile ?? null,
            affiliations: await affiliationsFor(db, userId),
            researchWork: await researchWorkFor(db, userId),
        }
    })

export const saveResearcherProfileAction = new Action('saveResearcherProfileAction', { performsMutations: true })
    .params(profileSchema)
    .middleware(async ({ session }) => ({ id: session?.user.id }))
    .requireAbilityTo('update', 'User')
    .handler(async ({ session, params, db }) => {
        const userId = session.user.id
        const primaryEmail = await chosenPrimaryEmail(db, userId, params.email)

        const savedAt = new Date()
        const fields = {
            educationInstitution: params.educationInstitution,
            educationDegree: params.degree,
            educationFieldOfStudy: params.fieldOfStudy,
            educationIsCurrentlyPursuing: params.isCurrentlyPursuing,
            educationExpectedCompletionYear: params.isCurrentlyPursuing ? params.expectedCompletionYear : null,
            professionalBackgroundUrl: params.professionalBackgroundUrl,
            additionalDetails: hasLexicalContent(params.additionalDetails)
                ? JSON.parse(params.additionalDetails)
                : null,
            savedAt,
        }
        await db
            .insertInto('researcherProfile')
            .values({ userId, ...fields })
            .onConflict((oc) => oc.column('userId').doUpdateSet(fields))
            .execute()

        await db.deleteFrom('researcherPosition').where('userId', '=', userId).execute()
        await db
            .insertInto('researcherPosition')
            .values(
                params.affiliations.map(({ affiliation, position, profileUrl }, sortOrder) => ({
                    userId,
                    affiliation,
                    position,
                    profileUrl: profileUrl || null,
                    sortOrder,
                })),
            )
            .execute()

        await db.deleteFrom('researcherResearchWork').where('userId', '=', userId).execute()
        const researchWork = params.researchWork.filter(({ description, url }) => description && url)
        if (researchWork.length > 0) {
            await db
                .insertInto('researcherResearchWork')
                .values(
                    researchWork.map(({ description, url }, sortOrder) => ({ userId, description, url, sortOrder })),
                )
                .execute()
        }

        await audit({ userId, eventType: 'UPDATED', recordType: 'USER', recordId: userId }, db)

        if (primaryEmail?.updatesUser) {
            await db
                .updateTable('user')
                .set({ email: primaryEmail.emailAddress })
                .where('id', '=', userId)
                .execute()
                .catch((err) => {
                    // A user whose Clerk account dropped the address or was deleted can still hold it here.
                    if (isPgUniqueViolation(err)) throw new ActionFailure({ email: PROFILE_EMAIL_TAKEN_ERROR })
                    throw err
                })
        }
        // Clerk goes last, so a failure there rolls back every write above.
        if (primaryEmail?.updatesClerk) await setClerkPrimaryEmail(primaryEmail.clerkId, primaryEmail.id)

        return { savedAt }
    })

export const updatePersonalInfoAction = new Action('updatePersonalInfoAction', { performsMutations: true })
    .params(personalInfoSchema)
    .middleware(async ({ session }) => ({ id: session?.user.id }))
    .requireAbilityTo('update', 'User')
    .handler(async ({ session, params, db }) => {
        const userId = session.user.id

        await updateClerkUserName(userId, params.firstName, params.lastName)

        await db
            .updateTable('user')
            .set({ firstName: params.firstName, lastName: params.lastName })
            .where('id', '=', userId)
            .executeTakeFirstOrThrow()

        return { success: true }
    })

export const updateEducationAction = new Action('updateEducationAction', { performsMutations: true })
    .params(educationSchema)
    .middleware(async ({ session }) => ({ id: session?.user.id }))
    .requireAbilityTo('update', 'User')
    .handler(async ({ session, params, db }) => {
        const userId = session.user.id

        await db
            .insertInto('researcherProfile')
            .values({ userId })
            .onConflict((oc) => oc.column('userId').doNothing())
            .execute()

        await db
            .updateTable('researcherProfile')
            .set({
                educationInstitution: params.educationalInstitution,
                educationDegree: params.degree,
                educationFieldOfStudy: params.fieldOfStudy,
                educationIsCurrentlyPursuing: params.isCurrentlyPursuing,
            })
            .where('userId', '=', userId)
            .executeTakeFirstOrThrow()

        return { success: true }
    })

export const updatePositionsAction = new Action('updatePositionsAction', { performsMutations: true })
    .params(z.object({ positions: z.array(positionSchema) }))
    .middleware(async ({ session }) => ({ id: session?.user.id }))
    .requireAbilityTo('update', 'User')
    .handler(async ({ session, params, db }) => {
        const userId = session.user.id

        await db
            .insertInto('researcherProfile')
            .values({ userId })
            .onConflict((oc) => oc.column('userId').doNothing())
            .execute()

        await db.deleteFrom('researcherPosition').where('userId', '=', userId).execute()

        if (params.positions.length > 0) {
            const rows = params.positions.map((p, idx) => ({
                userId,
                affiliation: p.affiliation,
                position: p.position,
                profileUrl: p.profileUrl || null,
                sortOrder: idx,
            }))
            await db.insertInto('researcherPosition').values(rows).execute()
        }

        return { success: true }
    })

export const updateResearchDetailsAction = new Action('updateResearchDetailsAction', { performsMutations: true })
    .params(researchDetailsSchema)
    .middleware(async ({ session }) => ({ id: session?.user.id }))
    .requireAbilityTo('update', 'User')
    .handler(async ({ session, params, db }) => {
        const userId = session.user.id

        await db
            .insertInto('researcherProfile')
            .values({ userId })
            .onConflict((oc) => oc.column('userId').doNothing())
            .execute()

        await db
            .updateTable('researcherProfile')
            .set({
                researchInterests: params.researchInterests,
                detailedPublicationsUrl: params.detailedPublicationsUrl,
                featuredPublicationsUrls: params.featuredPublicationsUrls,
            })
            .where('userId', '=', userId)
            .executeTakeFirstOrThrow()

        return { success: true }
    })

export const getResearcherProfileByUserIdAction = new Action('getResearcherProfileByUserIdAction')
    .params(z.object({ userId: z.string(), studyId: z.string() }))
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('view', 'Study')
    .handler(async ({ params: { userId, studyId }, db }) => {
        const study = await db
            .selectFrom('study')
            .select(['researcherId', 'piUserId'])
            .where('id', '=', studyId)
            .executeTakeFirstOrThrow(throwNotFound('Study'))

        // Without this, anyone who can view one study could read any user's PII by editing userId.
        // Must run after the view-Study check, so a caller without access cannot probe the ids.
        if (userId !== study.researcherId && userId !== study.piUserId) {
            const msg = `getResearcherProfileByUserIdAction: user ${userId} is not associated with study ${studyId}`
            logger.info(msg)
            throw new ActionFailure({ permission_denied: msg })
        }

        const user = await db
            .selectFrom('user')
            .select(['id', 'firstName', 'lastName', 'email'])
            .where('id', '=', userId)
            .executeTakeFirst()

        if (!user) return null

        const profile = await db
            .selectFrom('researcherProfile')
            .select([...PROFILE_COLUMNS, ...OLD_PROFILE_COLUMNS])
            .where('userId', '=', userId)
            .executeTakeFirst()

        if (!profile) return { user, profile: null, positions: [], researchWork: [] }

        return {
            user,
            profile,
            positions: await affiliationsFor(db, userId),
            researchWork: await researchWorkFor(db, userId),
        }
    })
