// These routes run in production, so `assertQaEmail` is the only thing between them and real
// customer data — never add a /api/qa/* path that reaches these helpers without it. The unguarded
// findUser/deleteUserCompletely pair exists for DELETE /api/admin/users/[userId], which deletes a
// real account under its own org-admin guard; keeping them separate is what stops an accidental
// unguarded call.
//
// Authentication (requireQaAuth) no longer implies authorization: it identifies the caller, and
// every route must then call requireAdminOfOrgs with the org(s) that request targets. A new route
// that skips that second call is authenticated-but-unauthorized — any signed-in user reaches it.
//
// Deletion order is FK-safe by hand: a new table referencing user.id without ON DELETE CASCADE
// breaks deletion at runtime, so give it a cascade or add it below.
import { sql, type Kysely } from 'kysely'
import { env } from '@/server/config'
import { type DB } from '@/database/types'
import { type SessionUser } from '@/lib/types'
import { clerkClient, verifyToken } from '@clerk/nextjs/server'
import { TokenVerificationError, TokenVerificationErrorReason as Reason } from '@clerk/backend/errors'
import { headers } from 'next/headers'
import { marshalSession } from '@/server/session'
import { deleteFolderContents } from '@/server/aws'
import { pathForStudy } from '@/lib/paths'
import { isClerkNotFoundError } from '@/lib/clerk-org-sync-core'
import { hasVerifiedSecondFactor } from '@/lib/second-factor'
import logger from '@/lib/logger'
import { localStorageContext, withTransaction } from '@/server/request-context'
import { detachJobStatusAuthor } from '@/database/job-status-writer'

export type QaAuthResult =
    | { ok: true; user: SessionUser; isSiAdmin: boolean }
    | { ok: false; status: number; message: string }

export class QaForbiddenError extends Error {}

/**
 * The QA routes operate on production, where a stray id would otherwise reach a real
 * account. Restrict them to addresses whose local part starts with "qa-" (qa-bob@,
 * QA-Test@) — the convention QA fixtures follow — so a real user can never be the target.
 *
 * The trailing dash is load-bearing: a bare "qa" prefix also matches real given names
 * such as qasim@ and qadir@, which would classify an ordinary account as QA.
 */
export function assertQaEmail(email: string | null, context: string) {
    const localPart = (email ?? '').split('@')[0]
    if (!/^qa-/i.test(localPart)) {
        throw new QaForbiddenError(`${context} is not a QA account; expected an email starting with "qa-"`)
    }
}

// A token that fails these checks is the caller's mistake, already answered with a 401. Key and
// JWKS failures are ours and stay Sentry events. Clerk rejects a token from another Clerk instance
// as JWKKidMismatch, before it checks the signature: our JWKS has no key with that kid.
const CALLER_TOKEN_FAULTS = new Set<string>([
    Reason.JWKKidMismatch,
    Reason.TokenExpired,
    Reason.TokenInvalid,
    Reason.TokenInvalidAlgorithm,
    Reason.TokenInvalidAuthorizedParties,
    Reason.TokenInvalidIssuer,
    Reason.TokenInvalidSignature,
    Reason.TokenNotActiveYet,
    Reason.TokenIatInTheFuture,
])

const isCallerTokenFault = (error: unknown): error is TokenVerificationError =>
    error instanceof TokenVerificationError && CALLER_TOKEN_FAULTS.has(error.reason)

/**
 * Authenticate a QA route caller. Authorization is a separate step: every caller must
 * then pass the resolved auth to requireAdminOfOrgs with the org(s) the request
 * targets. Authentication alone grants nothing.
 *
 * These live under /api/*, which clerkMiddleware() is configured to skip (see the
 * matcher in proxy.ts), so the middleware-coupled `auth()` helper has no context to
 * read and throws. Instead we verify the caller's Clerk session token directly from
 * the `Authorization: Bearer <token>` header with `verifyToken` — the standalone
 * primitive that does not require the middleware to have run.
 */
export async function requireQaAuth(): Promise<QaAuthResult> {
    const authHeader = (await headers()).get('Authorization') || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : ''
    if (!token) {
        return { ok: false, status: 401, message: 'Authentication required' }
    }

    let claims
    try {
        // The standalone verifyToken (unlike auth()/clerkClient()) does not read CLERK_SECRET_KEY
        // from the environment on its own — it only uses the key passed in options. Without it,
        // JWK resolution fails and the guard rejects every request, so pass the secret explicitly.
        claims = await verifyToken(token, { secretKey: env.CLERK_SECRET_KEY })
    } catch (error) {
        if (isCallerTokenFault(error)) {
            logger.info('QA cleanup token rejected:', error.reason)
        } else {
            logger.warn('QA cleanup token verification failed', error)
        }
        return { ok: false, status: 401, message: 'Authentication required' }
    }

    if (!hasVerifiedSecondFactor(claims.fva)) {
        return { ok: false, status: 401, message: 'Second factor verification required' }
    }

    const session = await marshalSession(claims.sub, claims)
    if (!session) {
        return { ok: false, status: 401, message: 'Authentication required' }
    }

    return { ok: true, user: session.user, isSiAdmin: session.user.isSiAdmin }
}

export class QaCleanupNotFoundError extends Error {}

/**
 * Orgs the actor administers, read from org_user rather than the session claims: the
 * claims are cached Clerk metadata that marshalSession will happily serve stale, and a
 * revoked org admin must not keep deleting things until their token refreshes. The SI-admin
 * flag still comes from those claims, so that path does not get the same guarantee.
 */
async function adminOrgSlugs(db: Kysely<DB>, userId: string) {
    const rows = await db
        .selectFrom('orgUser')
        .innerJoin('org', 'org.id', 'orgUser.orgId')
        .select('org.slug')
        .where('orgUser.userId', '=', userId)
        .where('orgUser.isAdmin', '=', true)
        .execute()
    return new Set(rows.map((row) => row.slug))
}

/**
 * Authorize a QA request against the org(s) it targets: the actor must be an admin of
 * EVERY one of them. An SI admin passes unconditionally — org admin is a loosening of
 * that guard, not a replacement, so the QA tooling no longer needs an SI account.
 *
 * Requiring every org rather than any is what keeps a request inside the caller's
 * blast radius: an admin of org A must not reach a record that org B also owns.
 */
export async function requireAdminOfOrgs(
    db: Kysely<DB>,
    auth: { user: SessionUser; isSiAdmin: boolean },
    orgSlugs: string[],
): Promise<QaAuthResult> {
    if (auth.isSiAdmin) return { ok: true, user: auth.user, isSiAdmin: true }

    const administered = await adminOrgSlugs(db, auth.user.id)
    const missing = orgSlugs.filter((slug) => !administered.has(slug))
    if (orgSlugs.length === 0 || missing.length > 0) {
        // Any signed-in user reaches this far, so the message must not name the target's orgs.
        return { ok: false, status: 403, message: 'admin access required' }
    }

    return { ok: true, user: auth.user, isSiAdmin: false }
}

/**
 * Every org an account touches, for the routes whose target is an account rather than a
 * single record: its memberships plus both orgs of every study it owns.
 *
 * Deleting or reprovisioning a user is not org-scoped — it takes the Clerk account, every
 * membership, and every study they own, wherever those live. A study's files sit under the
 * enclave (org_id) while the researcher's membership is usually the lab (submitted_by_org_id),
 * so membership alone would let a lab admin erase an enclave's data. An org admin must
 * administer all of these; otherwise the account stays SI-admin-only.
 */
export async function orgSlugsForUser(db: Kysely<DB>, userId: string) {
    const memberships = db
        .selectFrom('orgUser')
        .innerJoin('org', 'org.id', 'orgUser.orgId')
        .select('org.slug')
        .where('orgUser.userId', '=', userId)
    const studyEnclaves = db
        .selectFrom('study')
        .innerJoin('org', 'org.id', 'study.orgId')
        .select('org.slug')
        .where('study.researcherId', '=', userId)
    const studyLabs = db
        .selectFrom('study')
        .innerJoin('org', 'org.id', 'study.submittedByOrgId')
        .select('org.slug')
        .where('study.researcherId', '=', userId)

    const rows = await memberships.union(studyEnclaves).union(studyLabs).execute()
    return rows.map((row) => row.slug)
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Resolve the `{idOrEmail}` path segment used to name a user. Callers work from email
 * addresses, not internal ids, so accept either: anything containing an "@" is matched
 * case-insensitively against `user.email`, otherwise it is treated as a user id.
 *
 * No QA guard — this resolves ANY account. The QA routes must call findQaUser instead;
 * this exists for the SI-admin delete route, which is deliberately not QA-restricted.
 */
export async function findUser(db: Kysely<DB>, idOrEmail: string) {
    const identifier = decodeURIComponent(idOrEmail)
    const query = db.selectFrom('user').select(['id', 'clerkId', 'email'])

    let user
    if (identifier.includes('@')) {
        user = await query.where(sql`lower(email)`, '=', identifier.toLowerCase()).executeTakeFirst()
    } else if (UUID_RE.test(identifier)) {
        user = await query.where('id', '=', identifier).executeTakeFirst()
    }
    // A non-uuid, non-email segment never matches: comparing it to the uuid column would
    // make Postgres raise instead of returning the 404 the caller expects.

    if (!user) throw new QaCleanupNotFoundError(`user ${identifier} not found`)
    return user
}

/**
 * Resolve a user for the QA routes: findUser, then the QA guard. Every /api/qa/* caller
 * must go through this rather than findUser — the guard is what keeps those routes off
 * real accounts in production.
 */
export async function findQaUser(db: Kysely<DB>, idOrEmail: string) {
    const user = await findUser(db, idOrEmail)
    // Checked against the stored address rather than the caller's input, so passing a
    // real user's id cannot bypass it.
    assertQaEmail(user.email, `user ${decodeURIComponent(idOrEmail)}`)
    return user
}

async function deleteStudyRows(db: Kysely<DB>, studyId: string) {
    const jobs = await db.selectFrom('studyJob').select('id').where('studyId', '=', studyId).execute()
    if (jobs.length > 0) {
        const jobIds = jobs.map((job) => job.id)
        // eslint-disable-next-line custom/noJobStatusWrites -- the jobs themselves are deleted below
        await db.deleteFrom('jobStatusChange').where('studyJobId', 'in', jobIds).execute()
        await db.deleteFrom('studyJobFile').where('studyJobId', 'in', jobIds).execute()
        // eslint-disable-next-line custom/noJobStatusWrites -- every job of the study goes, with the study
        await db.deleteFrom('studyJob').where('id', 'in', jobIds).execute()
    }
    await db.deleteFrom('yjsDocument').where('studyId', '=', studyId).execute()
    await deleteStudyAgreementRows(db, studyId)
    await db.deleteFrom('study').where('id', '=', studyId).execute()
}

// Nothing in the legal_document chain cascades, so a study with a published agreement would
// otherwise fail the delete on the study_id foreign key.
async function deleteStudyAgreementRows(db: Kysely<DB>, studyId: string) {
    const documents = await db.selectFrom('legalDocument').select('id').where('studyId', '=', studyId).execute()
    if (!documents.length) return

    const documentIds = documents.map((document) => document.id)
    const versions = await db
        .selectFrom('legalDocumentVersion')
        .select('id')
        .where('legalDocumentId', 'in', documentIds)
        .execute()

    if (versions.length) {
        const versionIds = versions.map((version) => version.id)
        await db.deleteFrom('legalDocumentAcknowledgement').where('legalDocumentVersionId', 'in', versionIds).execute()
        await db.deleteFrom('legalDocumentVersion').where('id', 'in', versionIds).execute()
    }

    await db.deleteFrom('legalDocument').where('id', 'in', documentIds).execute()
}

/**
 * Fully delete a study: its jobs and their related rows, collaborative-editing
 * documents, and the study row (cascades proposal comments) in one transaction,
 * then its S3 folder once the rows are committed.
 */
export async function deleteStudyCompletely(db: Kysely<DB>, orgSlug: string, studyId: string) {
    const deleteFolder = () => deleteFolderContents(pathForStudy({ orgSlug, studyId }))
    await withTransaction(db, (trx) => deleteStudyRows(trx, studyId))
    if (!db.isTransaction) return await deleteFolder()

    // Joined to a caller's transaction, the rows are not gone until that caller commits.
    const ctx = localStorageContext.getStore()
    if (ctx?.db !== db || !ctx.afterCommit) throw new Error('cannot tell when this transaction commits')
    ctx.afterCommit(deleteFolder)
}

/**
 * Look up a study (throwing QaCleanupNotFoundError if absent) and apply the QA guard.
 *
 * A study has no email of its own, so the guard is applied to its researcher: only
 * studies owned by a qa- prefixed account are eligible. Split from the delete itself so
 * callers can reject an ineligible target before auditing an attempt against it.
 *
 * `orgSlug` is the enclave that holds the study's files; `orgSlugs` adds the lab that
 * submitted it, which is what a route must authorize against — the study is both orgs' data.
 */
export async function findQaStudy(db: Kysely<DB>, studyId: string) {
    if (!UUID_RE.test(studyId)) throw new QaCleanupNotFoundError(`study ${studyId} not found`)

    const study = await db
        .selectFrom('study')
        .innerJoin('org as enclave', 'enclave.id', 'study.orgId')
        .innerJoin('org as lab', 'lab.id', 'study.submittedByOrgId')
        .innerJoin('user as researcher', 'researcher.id', 'study.researcherId')
        .select([
            'study.id as studyId',
            'enclave.slug as orgSlug',
            'lab.slug as submittedByOrgSlug',
            'researcher.email as researcherEmail',
        ])
        .where('study.id', '=', studyId)
        .executeTakeFirst()

    if (!study) throw new QaCleanupNotFoundError(`study ${studyId} not found`)
    assertQaEmail(study.researcherEmail, `study ${studyId} researcher`)

    return { ...study, orgSlugs: [...new Set([study.orgSlug, study.submittedByOrgSlug])] }
}

/**
 * Delete a QA-owned study and its S3 folder. The real user-facing delete goes through
 * deleteStudyCompletely and is unaffected by the QA guard.
 */
export async function deleteStudyById(db: Kysely<DB>, studyId: string) {
    const study = await findQaStudy(db, studyId)
    await deleteStudyCompletely(db, study.orgSlug, study.studyId)
}

/**
 * Fully delete an ALREADY-RESOLVED user: the studies they own, their dependent rows, the
 * user row, and the backing Clerk account.
 *
 * Ownership is researcher_id only. Studies where the account is merely PI or reviewer are
 * detached, not deleted — those can belong to a real researcher.
 *
 * Takes the user rather than an identifier so the caller decides which lookup applied:
 * findQaUser for the QA routes, findUser for the SI-admin route. Do not add an identifier
 * overload here — that is how a caller ends up bypassing the QA guard by accident.
 */
export async function deleteUserCompletely(
    db: Kysely<DB>,
    user: { id: string; clerkId: string; email: string | null },
) {
    const userId = user.id

    // study.researcher_id / pi_user_id / reviewer_id reference user.id with no cascade,
    // so every reference has to be cleared before the user row goes. Only the studies the
    // QA account *owns* (researcher_id, the non-nullable column) are deleted. A study
    // merely reviewed or PI'd by a QA account can belong to a real researcher — deleting
    // it would destroy that researcher's work — so those nullable references are detached
    // instead. Org slugs are captured up front for the post-commit S3 cleanup.
    const studies = await db
        .selectFrom('study')
        .innerJoin('org', 'org.id', 'study.orgId')
        .select(['study.id as studyId', 'org.slug as orgSlug'])
        .where('study.researcherId', '=', userId)
        .execute()

    await withTransaction(db, async (trx) => {
        for (const study of studies) {
            await deleteStudyRows(trx, study.studyId)
        }
        // Studies owned by someone else outlive the QA account that was assigned to them.
        await trx.updateTable('study').set({ piUserId: null }).where('piUserId', '=', userId).execute()
        await trx.updateTable('study').set({ reviewerId: null }).where('reviewerId', '=', userId).execute()
        // Releasing the IDE rather than blocking the delete: an unclaimed workspace is the state
        // the code page can recover from on its own, and the owner's account is going away.
        await trx.updateTable('study').set({ ideOwnerId: null }).where('ideOwnerId', '=', userId).execute()
        // study_review_comment.author_id is ON DELETE RESTRICT — clear it first.
        await trx.deleteFrom('studyReviewComment').where('authorId', '=', userId).execute()
        await trx.deleteFrom('studyProposalComment').where('authorId', '=', userId).execute()
        await detachJobStatusAuthor(trx, userId)
        // Written by the signup flow, one row per enforced published document, so every
        // fully-signed-up account has these — which is why the QA signup suite's teardown
        // was the thing that found them missing here.
        await trx.deleteFrom('legalDocumentAcknowledgement').where('userId', '=', userId).execute()
        await trx.deleteFrom('orgUser').where('userId', '=', userId).execute()
        await trx.deleteFrom('userPublicKey').where('userId', '=', userId).execute()
        // researcher_profile (and its researcher_position rows) cascade from user.
        await trx.deleteFrom('user').where('id', '=', userId).execute()
    })

    for (const study of studies) {
        await deleteFolderContents(pathForStudy({ orgSlug: study.orgSlug, studyId: study.studyId }))
    }
    await deleteClerkUser(user.clerkId)

    // Returned so the caller can audit what was removed; the row itself is gone by now.
    return user
}

/**
 * Resolve the open (unclaimed) invites a QA cleanup names: one invite by id, or every
 * open invite addressed to an email. The email form exists because a deleted QA account
 * leaves its unaccepted invites behind, and the caller knows the address, not the ids.
 *
 * A claimed invite is not returned: it is the record of an accepted membership rather
 * than a live link, so there is nothing to revoke and the caller gets the usual 404.
 */
export async function findQaInvites(db: Kysely<DB>, idOrEmail: string) {
    const identifier = decodeURIComponent(idOrEmail)
    const query = db
        .selectFrom('pendingUser')
        .innerJoin('org', 'org.id', 'pendingUser.orgId')
        .select(['pendingUser.id', 'pendingUser.email', 'org.slug as orgSlug'])
        .where('pendingUser.claimedByUserId', 'is', null)

    let invites: { id: string; email: string; orgSlug: string }[] = []
    if (identifier.includes('@')) {
        invites = await query.where(sql`lower(pending_user.email)`, '=', identifier.toLowerCase()).execute()
    } else if (UUID_RE.test(identifier)) {
        invites = await query.where('pendingUser.id', '=', identifier).execute()
    }

    if (!invites.length) throw new QaCleanupNotFoundError(`open invite ${identifier} not found`)
    // Checked against the stored addresses, so an invite id cannot reach a real person's invite.
    for (const invite of invites) assertQaEmail(invite.email, `invite ${invite.id}`)
    return invites
}

export async function deleteQaInvite(db: Kysely<DB>, inviteId: string) {
    await db.deleteFrom('pendingUser').where('id', '=', inviteId).where('claimedByUserId', 'is', null).execute()
}

/**
 * Fully delete a QA user. Accepts a user id or an email address, and applies the QA
 * guard — the entry point every /api/qa/* caller uses.
 */
export async function deleteUserById(db: Kysely<DB>, idOrEmail: string) {
    return await deleteUserCompletely(db, await findQaUser(db, idOrEmail))
}

/**
 * Delete the Clerk account. A missing Clerk user is not an error — the account is
 * already gone, so log and continue. Any other failure (auth/config/network/5xx)
 * rethrows so the caller sees the cleanup did not complete.
 */
async function deleteClerkUser(clerkId: string) {
    const client = await clerkClient()
    try {
        await client.users.deleteUser(clerkId)
    } catch (error) {
        if (!isClerkNotFoundError(error)) throw error
        logger.warn(`clerk user ${clerkId} was already deleted before QA cleanup`)
    }
}
