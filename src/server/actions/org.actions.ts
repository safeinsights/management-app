'use server'

import { Routes } from '@/lib/routes'
import { ActionSuccessType } from '@/lib/types'
import { orgSchema, orgDescriptionField, orgNameField, updateOrgSchema, type PublicOrg } from '@/schema/org'
import { revalidatePath } from 'next/cache'
import { orgIdFromSlug } from '../db/queries'
import { Action, ActionFailure, z } from './action'
import { type DBExecutor } from '@/database'
import { isPgUniqueViolation } from '@/lib/errors'
import { Language } from '@/database/types'
import { deleteOrgFromClerk, syncOrgToClerk } from '@/server/clerk-org-sync'
import { fusionEnabledEnclaves, isFusionEnabledOrg } from '@/server/db/fusion-flags'

// Mass-assignment path: overwriting settings.publicKey would let an org admin forge M2M API JWTs,
// and flipping type lab->enclave grants reviewer abilities — hence ('manage','all') (MA-5).
export const updateOrgAction = new Action('updateOrgAction', { performsMutations: true })
    .params(updateOrgSchema)
    .requireAbilityTo('manage', 'all')
    .handler(async ({ params: { id, ...update }, db }) => {
        const org = await db
            .updateTable('org')
            .set(update)
            .where('id', '=', id)
            .returningAll()
            .executeTakeFirstOrThrow()
        await syncOrgToClerk(org.slug)
        return org
    })

export const insertOrgAction = new Action('insertOrgAction', { performsMutations: true })
    .params(orgSchema)
    .middleware(async ({ params: { slug } }) => ({ orgSlug: slug }))
    .requireAbilityTo('create', 'Org')
    .handler(async ({ db, params: org }) => {
        const inserted = await db
            .insertInto('org')
            .values(org)
            .returningAll()
            .executeTakeFirstOrThrow()
            .catch((err) => {
                if (isPgUniqueViolation(err))
                    throw new ActionFailure(`An organization with the slug "${org.slug}" already exists.`)
                throw err
            })
        await syncOrgToClerk(inserted.slug)
        return inserted
    })

export const fetchUsersOrgsAction = new Action('fetchUsersOrgsAction')
    .requireAbilityTo('view', 'Orgs')
    .handler(async ({ db, session }) => {
        return await db
            .selectFrom('orgUser')
            .innerJoin('org', 'org.id', 'orgUser.orgId')
            .select(['org.id', 'org.name', 'org.slug', 'org.type', 'orgUser.isAdmin'])
            .where('orgUser.userId', '=', session.user.id)
            .execute()
    })

// Returns every org's email and settings, including enclave publicKeys; the SI-admin console
// layout applies no gate, so this check is the only one (MA-6).
export const fetchAdminOrgsWithStatsAction = new Action('fetchAdminOrgsWithStatsAction')
    .requireAbilityTo('manage', 'all')
    .handler(async ({ db }) => {
        // One subquery per table: joining all four multiplies their rows per org (OTTER-877).
        return await db
            .selectFrom('org')
            .select((eb) => [
                'org.id',
                'org.name',
                'org.email',
                'org.slug',
                'org.type',
                'org.settings',
                eb
                    .cast<number>(
                        eb
                            .selectFrom('orgUser')
                            .select((sub) => sub.fn.countAll().as('count'))
                            .whereRef('orgUser.orgId', '=', 'org.id'),
                        'integer',
                    )
                    .as('totalUsers'),
                eb
                    .cast<number>(
                        eb
                            .selectFrom('study')
                            .select((sub) => sub.fn.countAll().as('count'))
                            .whereRef('study.orgId', '=', 'org.id')
                            .where('study.deletedAt', 'is', null),
                        'integer',
                    )
                    .as('totalStudies'),
                eb
                    .cast<number>(
                        eb
                            .selectFrom('orgCodeEnv')
                            .select((sub) => sub.fn.countAll().as('count'))
                            .whereRef('orgCodeEnv.orgId', '=', 'org.id'),
                        'integer',
                    )
                    .as('totalCodeEnvs'),
                eb
                    .cast<number>(
                        eb
                            .selectFrom('orgDataSource')
                            .select((sub) => sub.fn.countAll().as('count'))
                            .whereRef('orgDataSource.orgId', '=', 'org.id'),
                        'integer',
                    )
                    .as('totalDataSources'),
            ])
            .execute()
    })

// Invites and memberships go with the org. Studies, legal documents and code environments need a purge
// the cascade can't do (code envs own starter code in S3), so they block it (OTTER-986).
const orgHasRecords = async (db: DBExecutor, orgId: string) => {
    const [study, legalDocument, codeEnv] = await Promise.all([
        db
            .selectFrom('study')
            .select('id')
            .where((eb) => eb.or([eb('orgId', '=', orgId), eb('submittedByOrgId', '=', orgId)]))
            .executeTakeFirst(),
        db.selectFrom('legalDocument').select('id').where('orgId', '=', orgId).executeTakeFirst(),
        db.selectFrom('orgCodeEnv').select('id').where('orgId', '=', orgId).executeTakeFirst(),
    ])
    return Boolean(study || legalDocument || codeEnv)
}

export const deleteOrgAction = new Action('deleteOrgAction', { performsMutations: true })
    .params(z.object({ orgId: z.string() }))
    .requireAbilityTo('delete', 'Org')
    .handler(async ({ db, params: { orgId } }) => {
        const org = await db.selectFrom('org').select('slug').where('id', '=', orgId).executeTakeFirstOrThrow()
        if (await orgHasRecords(db, orgId)) {
            throw new ActionFailure(
                "This organization has studies, legal documents or code environments, so it can't be deleted.",
            )
        }
        await db.deleteFrom('pendingUser').where('orgId', '=', orgId).execute()
        await db.deleteFrom('orgUser').where('orgId', '=', orgId).execute()
        await db.deleteFrom('org').where('id', '=', orgId).execute()
        await deleteOrgFromClerk(org.slug)
    })

// Fixed locale, so the order does not depend on the server's default one.
const orgNameCollator = new Intl.Collator('en', { sensitivity: 'base' })

// Cross-org by design. Selects catalog columns only — keep it that way (MA-6).
export const getStudyCapableEnclaveOrgsAction = new Action('getStudyCapableEnclaveOrgsAction')
    .requireAbilityTo('view', 'Orgs')
    .handler(async ({ db }) => {
        const orgs = await db
            .selectFrom('org')
            .select(['org.slug', 'org.name', 'org.type'])
            .where((eb) =>
                eb.exists(
                    eb
                        .selectFrom('orgCodeEnv')
                        .select('orgCodeEnv.id')
                        .whereRef('orgCodeEnv.orgId', '=', 'org.id')
                        .where('orgCodeEnv.isTesting', '=', false),
                ),
            )
            .where('org.type', '=', 'enclave')
            .execute()

        // Sorted here rather than in SQL so the order does not depend on the database collation (OTTER-1107).
        return orgs.sort((a, b) => orgNameCollator.compare(a.name, b.name) || a.slug.localeCompare(b.slug, 'en'))
    })

// What a lab needs to start a fusion study: whether it may, and which Data Partners it can combine.
// Cross-org like the catalog above, and catalog columns only. A lab that is not enabled gets nothing.
export const getFusionEnabledEnclaveOrgsAction = new Action('getFusionEnabledEnclaveOrgsAction')
    .requireAbilityTo('view', 'Orgs')
    .params(z.object({ labSlug: z.string().min(1) }))
    .handler(async ({ db, session, params: { labSlug } }) => {
        const lab = session?.orgs[labSlug]
        if (!lab || lab.type !== 'lab' || !(await isFusionEnabledOrg(db, lab.id))) {
            return { isLabEnabled: false, orgs: [] }
        }
        const orgs = await fusionEnabledEnclaves(db)
        return {
            isLabEnabled: true,
            orgs: orgs
                .map(({ slug, name }) => ({ slug, name }))
                .sort((a, b) => orgNameCollator.compare(a.name, b.name) || a.slug.localeCompare(b.slug, 'en')),
        }
    })

type StarterCodeUrl = { fileName: string; url: string }
type LanguageOption = {
    value: Language
    label: string
    starterCodeUrls: StarterCodeUrl[]
    commandLines: Record<string, string>
}

// Cross-org by design: a researcher needs the chosen enclave's languages to begin a proposal (MA-6).
export const getLanguagesForOrgAction = new Action('getLanguagesForOrgAction')
    .requireAbilityTo('view', 'Orgs')
    .params(z.object({ orgSlug: z.string().min(1) }))
    .handler(async ({ db, params: { orgSlug } }) => {
        const { languageLabels } = await import('@/lib/languages')
        const { signedUrlForFile } = await import('@/server/aws')

        const org = await db
            .selectFrom('org')
            .select(['name', 'id'])
            .where('slug', '=', orgSlug)
            .executeTakeFirstOrThrow()

        const rows = await db
            .selectFrom('orgCodeEnv')
            .select([
                'orgCodeEnv.id',
                'orgCodeEnv.language',
                'orgCodeEnv.starterCodeFileNames',
                'orgCodeEnv.commandLines',
            ])
            .where('orgCodeEnv.orgId', '=', org.id)
            .where('orgCodeEnv.isTesting', '=', false)
            .distinctOn('orgCodeEnv.language')
            .orderBy('orgCodeEnv.language')
            .orderBy('orgCodeEnv.createdAt', 'desc')
            .execute()

        const { pathForStarterCode } = await import('@/lib/paths')

        const languages = await Promise.all(
            rows.map(async (l) => ({
                value: l.language,
                label: languageLabels[l.language],
                starterCodeUrls: await Promise.all(
                    l.starterCodeFileNames.map(async (fileName) => ({
                        fileName,
                        url: await signedUrlForFile(pathForStarterCode({ orgSlug, codeEnvId: l.id, fileName })),
                    })),
                ),
                commandLines: l.commandLines,
            })),
        )

        return {
            orgName: org.name,
            languages: languages as LanguageOption[],
        }
    })

// Cross-org download is the intended researcher flow, so this stays on `view Orgs`; the admin
// console's editor view is fetchStarterCodeAction, scoped via `view OrgConfig` (MA-6).
export const getStarterCodeUrlAction = new Action('getStarterCodeUrlAction')
    .requireAbilityTo('view', 'Orgs')
    .params(z.object({ orgSlug: z.string(), language: z.string() }))
    .handler(async ({ db, params: { orgSlug, language } }) => {
        const { signedUrlForFile } = await import('@/server/aws')
        const { pathForStarterCode } = await import('@/lib/paths')

        const org = await db.selectFrom('org').select(['id']).where('slug', '=', orgSlug).executeTakeFirstOrThrow()

        const row = await db
            .selectFrom('orgCodeEnv')
            .select(['orgCodeEnv.id', 'orgCodeEnv.starterCodeFileNames'])
            .where('orgCodeEnv.orgId', '=', org.id)
            .where('orgCodeEnv.language', '=', language as Language)
            .where('orgCodeEnv.isTesting', '=', false)
            .orderBy('orgCodeEnv.createdAt', 'desc')
            .executeTakeFirst()

        if (!row?.starterCodeFileNames?.length) {
            return { starterCodeUrls: [] as StarterCodeUrl[] }
        }

        const starterCodeUrls = await Promise.all(
            row.starterCodeFileNames.map(async (fileName) => ({
                fileName,
                url: await signedUrlForFile(pathForStarterCode({ orgSlug, codeEnvId: row.id, fileName }), {
                    ResponseContentDisposition: 'inline',
                }),
            })),
        )

        return { starterCodeUrls }
    })

// On the unconditioned `view Org`, so the handler narrows the row to PublicOrg columns (MA-6).
export const getOrgFromSlugAction = new Action('getOrgFromSlugAction')
    .params(z.object({ orgSlug: z.string() }))
    .middleware(orgIdFromSlug)
    .requireAbilityTo('view', 'Org')
    .handler(
        async ({ db, orgId }): Promise<PublicOrg> =>
            await db
                .selectFrom('org')
                .select(['id', 'slug', 'name', 'type', 'description'])
                .where('id', '=', orgId)
                .executeTakeFirstOrThrow(),
    )

export type OrgUserReturn = ActionSuccessType<typeof getUsersForOrgAction>[number]

// The field list is the whitelist that makes ('update','Org') safe for every org admin: keep type,
// slug, email and settings out of it (MA-5).
export const updateOrgSettingsAction = new Action('updateOrgSettingsAction', { performsMutations: true })
    .params(
        z.object({
            orgSlug: z.string(),
            name: orgNameField,
            description: orgDescriptionField.nullable().optional(),
        }),
    )
    .middleware(orgIdFromSlug)
    .requireAbilityTo('update', 'Org')
    .handler(async ({ db, orgId, params: { orgSlug, name, description } }) => {
        await db.updateTable('org').set({ name, description }).where('id', '=', orgId).executeTakeFirstOrThrow()
        await syncOrgToClerk(orgSlug)

        revalidatePath(Routes.adminSettings({ orgSlug }))
        revalidatePath(Routes.adminTeam({ orgSlug }))

        return { success: true, message: 'Organization settings updated successfully.' }
    })

export const getUsersForOrgAction = new Action('getUsersForOrgAction')
    .params(
        z.object({
            orgSlug: z.string(),
            sort: z.object({
                columnAccessor: z.enum(['fullName']),
                direction: z.enum(['asc', 'desc']),
            }),
        }),
    )
    .middleware(orgIdFromSlug)
    .requireAbilityTo('view', 'User')
    .handler(async ({ db, params: { orgSlug, sort } }) => {
        return await db
            .selectFrom('orgUser')
            .innerJoin('org', 'org.id', 'orgUser.orgId')
            .innerJoin('user', 'user.id', 'orgUser.userId')
            .leftJoin(
                (eb) =>
                    eb
                        .selectFrom('audit')
                        .distinctOn('audit.userId')
                        .select(['audit.userId', 'audit.createdAt'])
                        .orderBy('audit.userId', 'desc')
                        .orderBy('audit.createdAt', 'desc')
                        .as('latestAuditEntry'),
                (join) => join.onRef('latestAuditEntry.userId', '=', 'orgUser.userId'),
            )
            .select([
                'user.id',
                'user.fullName',
                'user.firstName',
                'user.lastName',
                'user.createdAt',
                'user.email',
                'orgUser.id as orgUserId',
                'orgUser.isAdmin',
                'org.type as orgType',
                'latestAuditEntry.createdAt as latestActivityAt',
            ])
            .where('org.slug', '=', orgSlug)
            .orderBy(sort.columnAccessor, sort.direction)
            .execute()
    })
