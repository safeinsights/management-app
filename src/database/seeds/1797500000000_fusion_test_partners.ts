import { sql, type Insertable, type Kysely } from 'kysely'
import type { DB } from '@/database/types'
import { TEST_USERS } from './1743608138837_test_users'

// Two Data Partners and a hub for testing a fusion study end to end. Their enclaves are the tunnel
// stacks of the fusion-testing repo, which sign as these slugs with the private halves of these keys.
// The hub holds no data: it is the destination of a study whose sources are the two Data Partners.
// The keys are test keys: they open nothing but these test organizations.
const PARTNER_DESCRIPTION = 'Test-only Data Partner for fusion studies'

export const HARNESS_ENCLAVES = [
    {
        slug: 'dp-a',
        name: 'Fusion Test Partner A',
        description: PARTNER_DESCRIPTION,
        id: '00000000-0000-4000-8000-000000000201',
        publicKey: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA1GkfPP1Ezo3qpkhBpQqh
Y5mZKKd8jyBNv4yXQsG9L8R4Qwa7KazPRr8mcijCq218cwSLAfq105DDg2GKJEg5
Hlz7NyyVjB+lVvJO1zFJp6tTdMelEdGnQKDNqC5MWw/rzePrYjIjqtmgtmhUEo+y
xk8NLDDiGZ9xqaoGGEy69Nw4buOFkzjhN+QuHkxp/PXttSrBWEY23oMTU+HM8qWD
pSm+yc3mwpJic/SpOnqsVTOBwrFA6IPYHai0IPw2CSTXT6A+OM9BniT8h5QDatYn
9v67zhrHVw+W/4sG10QLBuUm7EoCZK+bXva4BcdsoYvwI3sQuX4IH3mext24JEDv
wQIDAQAB
-----END PUBLIC KEY-----`,
    },
    {
        slug: 'dp-b',
        name: 'Fusion Test Partner B',
        description: PARTNER_DESCRIPTION,
        id: '00000000-0000-4000-8000-000000000202',
        publicKey: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAjVQ/NnKVon1ha/s98wEt
RXiwZNK0dLLBs3G09khDQoP4T2JNuVtAVs+5dRBSfK2gkvRteLYCysaGXr+2eoe6
ny0VN1nKMVaMtp7kiYWho4pAX8WnAeBiQR6DpnQqowTYYIvwhWpN2IMVZQcrcPTi
xB1OVoUqGkmlnPugks76WduMvRvd0Mnn3xLc5vwZXzsjSvOq/SlJSgqgvWq3o/GH
i+kPsDymLR54QDQ5x9qgj04hmKIWtInhNT0pFyGneJi3/AUMftFyg+FI0G4lAPHt
HxD0OXmHEZo/ZTWmfFj3VWVdbrwe6QiCxb161YCtdd/NP+YnzPsCJwxDBYyOokhL
UwIDAQAB
-----END PUBLIC KEY-----`,
    },
    {
        slug: 'safeinsights-fusion-hub',
        name: 'Fusion Test Hub',
        description: 'Test-only hub that runs the analysis of a fusion study',
        id: '00000000-0000-4000-8000-000000000203',
        publicKey: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3hSlV77A/VUNnLuGPHUb
rDCwo9WOib41TiEaa7I9lC3wSvaQ6nQolLGlzIl/nlpHgWwb/+CMLIoBSx0TQUPP
6hrJvudK22o30CACLIFzCfN3TV9GjKRJ0PeiDPJyjvk6XKbMStQi33E53abFyXFK
HLnUtu+v0ihVF3QQ1oIjzOSeI7r+SBwO9W+zKR2mMymYg7ndcXOHhwunkpjZRz+Q
bPI1I6tyoiKbd10txYfn8GuAuJ0JD+3V3lIlV807rYX4JScZKmiv1ZeeZ9LsfOL4
PGxZwJUz4bcEJAISU2uuO3tgwrGiQeOt7+CkxMgZM/+RvhqN6IgL78z8Bq5LK9Wy
6QIDAQAB
-----END PUBLIC KEY-----`,
    },
]

// The seeded labs a tester proposes from.
const LAB_SLUGS = ['openstax-lab', 'safe-insights-lab']

const CODE_ENVS: Pick<
    Insertable<DB['orgCodeEnv']>,
    'name' | 'identifier' | 'language' | 'url' | 'commandLines' | 'starterCodeFileNames'
>[] = [
    {
        name: 'R Code Environment',
        identifier: 'r-base',
        language: 'R',
        url: 'public.ecr.aws/docker/library/r-base:latest',
        commandLines: { r: 'Rscript main.r' },
        starterCodeFileNames: ['main.r'],
    },
    {
        name: 'Python Code Environment',
        identifier: 'python-base',
        language: 'PYTHON',
        // Carries the fusion SDK and the Trusted Output App helper, so a real Setup App can run the study.
        url: 'harbor.safeinsights.org/safeinsights-public/fusion-rc-python:0.1.0-test',
        commandLines: { py: 'python main.py' },
        starterCodeFileNames: ['main.py'],
    },
]

// The test admins too: a fusion decision needs membership of the Data Partner, which an SI admin's
// wider access does not stand in for.
const REVIEWER_EMAILS = TEST_USERS.filter((user) => user.role === 'reviewer' || user.role === 'admin').map((user) =>
    user.email.toLowerCase(),
)

async function seedCodeEnvs(db: Kysely<DB>, orgId: string) {
    const existing = await db.selectFrom('orgCodeEnv').select('id').where('orgId', '=', orgId).executeTakeFirst()
    if (existing) {
        // Environments seeded earlier keep their rows; only the image they point at follows this file.
        for (const { identifier, url } of CODE_ENVS) {
            if (!identifier) continue
            await db
                .updateTable('orgCodeEnv')
                .set({ url })
                .where('orgId', '=', orgId)
                .where('identifier', '=', identifier)
                .execute()
        }
        return
    }
    const codeEnvs = await db
        .insertInto('orgCodeEnv')
        .values(CODE_ENVS.map((env) => ({ ...env, orgId, isTesting: false })))
        .returning('id')
        .execute()
    const dataSource = await db
        .insertInto('orgDataSource')
        .values({ orgId, name: 'Fusion test data' })
        .returning('id')
        .executeTakeFirstOrThrow()
    await db
        .insertInto('orgDataSourceCodeEnv')
        .values(codeEnvs.map((env) => ({ dataSourceId: dataSource.id, codeEnvId: env.id })))
        .execute()
}

async function seedReviewers(db: Kysely<DB>, orgId: string) {
    const reviewers = await db
        .selectFrom('user')
        .select('id')
        .where(sql<string>`lower(email)`, 'in', REVIEWER_EMAILS)
        .execute()
    for (const { id: userId } of reviewers) {
        const membership = await db
            .selectFrom('orgUser')
            .select('id')
            .where('userId', '=', userId)
            .where('orgId', '=', orgId)
            .executeTakeFirst()
        if (!membership) await db.insertInto('orgUser').values({ userId, orgId, isAdmin: false }).execute()
    }
}

export async function seed(db: Kysely<DB>): Promise<void> {
    // The same two opt-in checks as 1743608138837_test_users.ts, inline for the same reason: this
    // seed adds publicly-known reviewers to organizations and must never run in production.
    if (process.env.ALLOW_TESTING_DATA !== 'TRUE') {
        console.warn('Skipping fusion test seed: ALLOW_TESTING_DATA=TRUE is not set.')
        return
    }
    const envName = (process.env.ENVIRONMENT_ID || '').toLowerCase()
    if (envName === 'production' || envName === 'prod') {
        console.warn('Refusing to seed fusion test data into a production environment.')
        return
    }

    for (const { publicKey, ...org } of HARNESS_ENCLAVES) {
        const settings = { publicKey, fusionEnabled: true }
        // An organization seeded under an earlier slug keeps its id, so it is renamed, not added again.
        await db.updateTable('org').set({ slug: org.slug, name: org.name }).where('id', '=', org.id).execute()
        const { id: orgId } = await db
            .insertInto('org')
            .values({
                ...org,
                type: 'enclave',
                email: `${org.slug}@example.com`,
                settings,
            })
            // The key always follows this file; a tester who switched fusion off keeps it off.
            .onConflict((oc) =>
                oc.column('slug').doUpdateSet({
                    settings: sql`jsonb_build_object('fusionEnabled', true) || org.settings || jsonb_build_object('publicKey', ${publicKey}::text)`,
                }),
            )
            .returning('id')
            .executeTakeFirstOrThrow()
        await seedCodeEnvs(db, orgId)
        await seedReviewers(db, orgId)
    }

    await db
        .updateTable('org')
        .set({ settings: sql`jsonb_build_object('fusionEnabled', true) || org.settings` })
        .where('slug', 'in', LAB_SLUGS)
        .where('type', '=', 'lab')
        .execute()
}
