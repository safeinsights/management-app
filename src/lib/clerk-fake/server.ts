// E2E Clerk fake, aliased in for `@clerk/nextjs/server` when E2E_FAKE_CLERK is set.
// The proxy and RSC auth paths resolve the same database Clerk id.

import { NextResponse, type NextRequest } from 'next/server'
import { readRoleCookieFromHeaders } from './cookie.server'
import { isFakeRole } from './fixtures'
import { buildSessionClaimsMetadata, defaultOrgSlug, FAKE_ROLES, fixtureForRole, type FakeFixture } from './fixtures'
import { buildFakeUser, setFakePrimaryEmail, type FakeUser } from './user-resource'
import { resolveClerkId } from './resolve-clerk-id.server'
import { buildRouteMatcher } from './route-matcher'
import { createFakeOrganizations } from './organizations'

export type User = FakeUser

type SessionClaims = {
    userMetadata: UserPublicMetadata
    unsafeMetadata: { currentOrgSlug?: string }
}

type AuthResult = {
    userId: string | null
    sessionClaims: SessionClaims | null
    factorVerificationAge: [number, number] | null
    orgSlug?: string
}

const SIGNED_OUT: AuthResult = { userId: null, sessionClaims: null, factorVerificationAge: null }

// Fixtures sign in with their second factor, so every fake session has verified it.
const VERIFIED_FVA: [number, number] = [0, 0]

function buildAuthResult(fixture: FakeFixture | null, userId: string | null): AuthResult {
    if (!fixture || !userId) return SIGNED_OUT
    const orgSlug = defaultOrgSlug(fixture)
    return {
        userId,
        orgSlug,
        factorVerificationAge: VERIFIED_FVA,
        sessionClaims: {
            userMetadata: buildSessionClaimsMetadata(fixture),
            unsafeMetadata: { currentOrgSlug: orgSlug },
        },
    }
}

export async function auth(): Promise<AuthResult> {
    const fixture = fixtureForRole(await readRoleCookieFromHeaders())
    if (!fixture) return SIGNED_OUT
    return buildAuthResult(fixture, await resolveClerkId(fixture))
}

export async function currentUser(): Promise<User | null> {
    const fixture = fixtureForRole(await readRoleCookieFromHeaders())
    if (!fixture) return null
    return { ...buildFakeUser(fixture), id: await resolveClerkId(fixture) }
}

// Used by the QA-cleanup routes under /api/*, which clerkMiddleware skips so auth() has no
// context. Returns the admin fixture's claims so a manual call still authorizes.
export async function verifyToken(
    _token: string,
    _options: unknown,
): Promise<{ sub: string; fva: [number, number] } & SessionClaims> {
    const fixture = fixtureForRole('admin')!
    return {
        sub: await resolveClerkId(fixture),
        fva: VERIFIED_FVA,
        userMetadata: buildSessionClaimsMetadata(fixture),
        unsafeMetadata: { currentOrgSlug: defaultOrgSlug(fixture) },
    }
}

const ALL_FIXTURES = FAKE_ROLES.map((role) => fixtureForRole(role)!)

// Matches either the deterministic fixture id or the real DB clerk_id, which forceUpdate
// paths pass in from auth().userId.
async function fixtureByClerkId(clerkId: string): Promise<FakeFixture | null> {
    const byFixture = ALL_FIXTURES.find((f) => f.clerkId === clerkId)
    if (byFixture) return byFixture
    for (const f of ALL_FIXTURES) {
        if ((await resolveClerkId(f)) === clerkId) return f
    }
    return null
}

const noop = async () => {}

// On globalThis so every server bundle layer in the process shares one org store.
const fakeOrganizations = () => {
    const g = globalThis as { __clerkFakeOrganizations?: ReturnType<typeof createFakeOrganizations>['api'] }
    g.__clerkFakeOrganizations ??= createFakeOrganizations().api
    return g.__clerkFakeOrganizations
}

function fakeClerkClient() {
    return {
        users: {
            getUser: async (clerkId: string) => {
                const fixture = (await fixtureByClerkId(clerkId)) ?? fixtureForRole('admin')!
                return { ...buildFakeUser(fixture), id: clerkId }
            },
            getUserList: async ({ emailAddress }: { emailAddress?: string[] } = {}) => {
                const email = emailAddress?.[0]
                const fixture = email
                    ? ALL_FIXTURES.find((f) => f.email.toLowerCase() === email.toLowerCase())
                    : undefined
                if (fixture) {
                    return { totalCount: 1, data: [buildFakeUser(fixture)] }
                }
                return { totalCount: 0, data: [] }
            },
            createUser: async ({ emailAddress }: { emailAddress?: string[] } = {}) => {
                const email = emailAddress?.[0] ?? 'fake-created@example.com'
                const id = `fake-created-${email}`
                return {
                    id,
                    emailAddresses: [{ id: `fake-email-${email}`, emailAddress: email }],
                    primaryEmailAddress: { emailAddress: email },
                }
            },
            updateUser: async (clerkId: string, params: { primaryEmailAddressID?: string } = {}) => {
                const fixture = await fixtureByClerkId(clerkId)
                if (fixture && params.primaryEmailAddressID) setFakePrimaryEmail(fixture, params.primaryEmailAddressID)
            },
            updateUserMetadata: noop,
            deleteUser: noop,
            disableUserMFA: noop,
            getOrganizationMembershipList: async () => ({ data: [] }),
        },
        organizations: fakeOrganizations(),
        emailAddresses: {
            createEmailAddress: async ({ emailAddress }: { emailAddress: string }) => ({
                id: 'fake-email',
                emailAddress,
            }),
            updateEmailAddress: async (id: string) => ({ id, verified: true }),
        },
        phoneNumbers: {
            deletePhoneNumber: noop,
        },
    }
}

export async function clerkClient() {
    return fakeClerkClient()
}

type MiddlewareAuth = () => Promise<AuthResult>
type MiddlewareHandler = (auth: MiddlewareAuth, req: NextRequest) => Promise<NextResponse | void> | NextResponse | void

export function clerkMiddleware(handler: MiddlewareHandler) {
    return async (req: NextRequest): Promise<NextResponse> => {
        const rawCookie = req.cookies.get('__e2e_role')?.value
        const fixture = fixtureForRole(isFakeRole(rawCookie) ? rawCookie : null)
        const result = buildAuthResult(fixture, fixture ? await resolveClerkId(fixture) : null)
        const authFn: MiddlewareAuth = async () => result
        const out = await handler(authFn, req)
        const res = out instanceof NextResponse ? out : NextResponse.next()
        return forwardAuthStatus(req, res, fixture ? 'signed-in' : 'signed-out')
    }
}

// Real clerkMiddleware forwards this request header the same way, and the root layout reads the
// session only when it is present.
function forwardAuthStatus(req: NextRequest, res: NextResponse, status: string): NextResponse {
    if (res.headers.get('x-middleware-next') !== '1') return res
    const override = 'x-middleware-override-headers'
    if (!res.headers.get(override)) {
        res.headers.set(override, [...req.headers.keys()].join(','))
        req.headers.forEach((value, key) => res.headers.set(`x-middleware-request-${key}`, value))
    }
    res.headers.set(override, `${res.headers.get(override)},x-clerk-auth-status`)
    res.headers.set('x-middleware-request-x-clerk-auth-status', status)
    return res
}

export function createRouteMatcher(patterns: string[]) {
    const match = buildRouteMatcher(patterns)
    return (req: NextRequest): boolean => match(req.nextUrl.pathname)
}
