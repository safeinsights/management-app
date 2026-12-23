import type { Kysely } from 'kysely'
import type { DB } from '@/database/types'
import { fakeUserId } from './ids'
import type { SampleRefs } from './refs'
import { TEST_CODE_ENVS } from '../seeds/1743608138837_test_users'

export type PersonKey = 'researcher' | 'reviewer' | 'wanda' | 'ima' | 'barry'

// Our own mailbox, like the QA accounts: this seed runs in production, the app mails org members, and
// anyone can read a mailinator inbox.
export const FAKE_PEOPLE = [
    {
        key: 'wanda',
        id: fakeUserId(1),
        firstName: 'Wanda',
        lastName: 'Variance',
        email: 'qa-review+sample-wanda@safeinsights.org',
        org: 'enclave',
        isAdmin: false,
    },
    {
        key: 'ima',
        id: fakeUserId(2),
        firstName: 'Ima',
        lastName: 'Hypothesis',
        email: 'qa-review+sample-ima@safeinsights.org',
        org: 'lab',
        isAdmin: false,
    },
    {
        key: 'barry',
        id: fakeUserId(3),
        firstName: 'Barry',
        lastName: 'Outlier',
        email: 'qa-review+sample-barry@safeinsights.org',
        org: 'enclave',
        isAdmin: true,
    },
] as const

export const PENDING_INVITES = [
    'qa-review+sample-newbie-grad@safeinsights.org',
    'qa-review+sample-tenure-track@safeinsights.org',
]

// Invites that earlier versions of this seed wrote. A re-invite would send the join link to a public inbox.
export const RETIRED_INVITES = [
    'si-sample-newbie-grad-dbfyq3@mailinator.com',
    'si-sample-tenure-track-dbfyq3@mailinator.com',
]

export const personIds = (refs: SampleRefs): Record<PersonKey, string> => ({
    researcher: refs.researcherId,
    reviewer: refs.reviewerId,
    wanda: fakeUserId(1),
    ima: fakeUserId(2),
    barry: fakeUserId(3),
})

async function seedFakePeople(db: Kysely<DB>, refs: SampleRefs) {
    await db
        .insertInto('user')
        .values(
            FAKE_PEOPLE.map((p) => ({
                id: p.id,
                clerkId: `sample-clerk-${p.key}`,
                firstName: p.firstName,
                lastName: p.lastName,
                email: p.email,
            })),
        )
        .onConflict((oc) => oc.column('id').doUpdateSet((eb) => ({ email: eb.ref('excluded.email') })))
        .execute()

    for (const person of FAKE_PEOPLE) {
        const orgId = person.org === 'enclave' ? refs.enclave.id : refs.lab.id
        const existing = await db
            .selectFrom('orgUser')
            .select('id')
            .where('userId', '=', person.id)
            .where('orgId', '=', orgId)
            .executeTakeFirst()
        if (!existing) {
            await db.insertInto('orgUser').values({ userId: person.id, orgId, isAdmin: person.isAdmin }).execute()
        }
    }
}

async function seedInvites(db: Kysely<DB>, refs: SampleRefs) {
    await db
        .deleteFrom('pendingUser')
        .where('email', 'in', RETIRED_INVITES)
        .where('claimedByUserId', 'is', null)
        .execute()
    for (const email of PENDING_INVITES) {
        const existing = await db
            .selectFrom('pendingUser')
            .select('id')
            .where('email', '=', email)
            .where('orgId', '=', refs.enclave.id)
            .executeTakeFirst()
        if (!existing) {
            await db
                .insertInto('pendingUser')
                .values({ email, orgId: refs.enclave.id, invitedByUserId: fakeUserId(3), isAdmin: false })
                .execute()
        }
    }
}

async function seedResearcherProfile(db: Kysely<DB>, refs: SampleRefs) {
    const inserted = await db
        .insertInto('researcherProfile')
        .values({
            userId: refs.researcherId,
            educationDegree: 'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
            educationFieldOfStudy: 'Educational Psychology',
            educationInstitution: 'University of Somewhere Sunny',
            researchInterests: ['procrastination dynamics', 'highlighter semiotics', 'snack-break econometrics'],
            featuredPublicationsUrls: ['https://example.org/papers/a-neon-inquiry'],
            detailedPublicationsUrl: 'https://example.org/~test-researcher',
            professionalBackgroundUrl: 'https://example.org/~test-researcher',
            savedAt: new Date(),
        })
        .onConflict((oc) => oc.column('userId').doNothing())
        .returning('userId')
        .executeTakeFirst()
    if (!inserted) return

    await db
        .insertInto('researcherPosition')
        .values([
            {
                userId: refs.researcherId,
                affiliation: 'OpenStax Lab',
                position: 'Associate Professor of Applied Procrastination',
                sortOrder: 0,
            },
            {
                userId: refs.researcherId,
                affiliation: 'Institute for Advanced Snacking',
                position: 'Visiting Fellow',
                sortOrder: 1,
            },
        ])
        .execute()

    await db
        .insertInto('researcherResearchWork')
        .values({
            userId: refs.researcherId,
            description: 'A Neon Inquiry: what students highlight and why',
            url: 'https://example.org/papers/a-neon-inquiry',
            sortOrder: 0,
        })
        .execute()
}

// Only the test-users seed's code envs: a made-up passing scan on one QA added hides its pending scan.
export async function seedCodeEnvScans(db: Kysely<DB>) {
    const unscanned = await db
        .selectFrom('orgCodeEnv')
        .innerJoin('org', 'org.id', 'orgCodeEnv.orgId')
        .select('orgCodeEnv.id')
        .where((eb) =>
            eb.or(
                TEST_CODE_ENVS.map((env) =>
                    eb.and([
                        eb('org.slug', '=', env.orgSlug),
                        eb('orgCodeEnv.name', '=', env.name),
                        eb('orgCodeEnv.identifier', '=', env.identifier),
                        eb('orgCodeEnv.url', '=', env.url),
                    ]),
                ),
            ),
        )
        .where(({ not, exists, selectFrom }) =>
            not(
                exists(
                    selectFrom('codeScan').select('codeScan.id').whereRef('codeScan.codeEnvId', '=', 'orgCodeEnv.id'),
                ),
            ),
        )
        .execute()
    if (!unscanned.length) return

    await db
        .insertInto('codeScan')
        .values(
            unscanned.map(({ id }) => ({
                codeEnvId: id,
                status: 'SCAN-COMPLETE' as const,
                results: 'No vulnerabilities found. The image is suspiciously tidy.',
            })),
        )
        .execute()
}

export async function seedExtras(db: Kysely<DB>, refs: SampleRefs) {
    await seedFakePeople(db, refs)
    await seedInvites(db, refs)
    await seedResearcherProfile(db, refs)
}
