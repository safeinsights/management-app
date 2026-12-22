import { CLERK_ADMIN_ORG_SLUG, UserOrgRoles } from '@/lib/types'
import { useAuth, useClerk, useSession, useSignIn, useUser } from '@clerk/nextjs'
import { auth as clerkAuth, clerkClient, currentUser as currentClerkUser } from '@clerk/nextjs/server'
import { useParams } from 'next/navigation'
import { Mock, vi } from 'vitest'
import { createFakeClerkOrgs } from './clerk-orgs'
import { BLANK_UUID, testEmail } from './identity'
import { setMockedLayoutUserInfo } from './layout-user-info'

type MockSession = {
    clerkUserId: string
    userId: string
    orgSlug: string
    email?: string
    imageUrl?: string
    firstName?: string
    lastName?: string
    orgId?: string
    roles?: Partial<UserOrgRoles>
    orgType?: 'enclave' | 'lab'
    isSiAdmin?: boolean
    twoFactorEnabled?: boolean
    // Clerk's fva claim; defaults to a session that passed its second factor.
    factorVerificationAge?: [number, number] | null
    // Ids must match real DB org ids when the mocked session drives server actions that
    // query by org id.
    extraOrgs?: Array<{ slug: string; id?: string; type?: 'enclave' | 'lab'; isAdmin?: boolean }>
}

export type ClerkMocks = ReturnType<typeof mockClerkSession>

export const mockClerkSession = (values: MockSession | null) => {
    if (values === null) {
        ;(useSession as Mock).mockReturnValue({
            session: null,
            isLoaded: true,
            isSignedIn: false,
        })
        ;(useUser as Mock).mockReturnValue({ isLoaded: true, isSignedIn: false, user: null })
        ;(clerkAuth as unknown as Mock).mockImplementation(() => ({ userId: null, sessionClaims: null }))
        setMockedLayoutUserInfo(null)
        ;(useClerk as Mock).mockReturnValue({
            signOut: vi.fn(),
        } as unknown as ReturnType<typeof useClerk>)
        return
    }

    const client = clerkClient as unknown as Mock
    const user = currentClerkUser as unknown as Mock
    const auth = clerkAuth as unknown as Mock
    const unsafeMetadata = {
        currentOrgSlug: values.orgSlug,
    }
    const orgs: Record<string, Partial<UserOrgRoles> & { id?: string; slug: string; type?: 'enclave' | 'lab' }> = {
        [values.orgSlug]: {
            id: values.orgId,
            slug: values.orgSlug,
            type: values.orgType || 'enclave',
            isAdmin: false,
            ...(values.roles || {}),
        },
    }

    if (values.isSiAdmin) {
        orgs[CLERK_ADMIN_ORG_SLUG] = {
            id: BLANK_UUID,
            slug: CLERK_ADMIN_ORG_SLUG,
            type: 'enclave',
            isAdmin: true,
        }
    }

    for (const extra of values.extraOrgs ?? []) {
        orgs[extra.slug] = {
            id: extra.id,
            slug: extra.slug,
            type: extra.type ?? 'enclave',
            isAdmin: extra.isAdmin ?? false,
        }
    }
    // As in production: the token and Clerk hold no orgs, and the root layout passes them.
    const publicMetadata = { format: 'v3', user: { id: values.userId }, teams: null }
    setMockedLayoutUserInfo({ ...publicMetadata, orgs } as UserInfo)
    const mockEmail = values.email || testEmail()
    const userProperties = {
        id: values.clerkUserId,
        banned: false,
        twoFactorEnabled: values.twoFactorEnabled ?? true,
        reload: vi.fn().mockResolvedValue(undefined),
        imageUrl: values.imageUrl,
        firstName: values.firstName,
        lastName: values.lastName,
        organizationMemberships: [],
        unsafeMetadata,
        publicMetadata,
        primaryEmailAddress: { emailAddress: mockEmail },
    }
    user.mockResolvedValue(userProperties)
    const fakeOrgs = createFakeClerkOrgs()
    const clientMocks = {
        organizations: fakeOrgs.api,
        users: {
            updateUser: vi.fn(),
            updateUserMetadata: vi.fn(),
            getUserList: vi.fn(async (params: { emailAddress?: string[] }) => {
                if (params.emailAddress && params.emailAddress.length > 0) {
                    return {
                        totalCount: 1,
                        data: [
                            {
                                id: values.clerkUserId,
                                firstName: 'Mocked',
                                lastName: 'User',
                                emailAddresses: [{ emailAddress: params.emailAddress[0] }],
                            },
                        ],
                    }
                }
                return { data: [], totalCount: 0 }
            }),
            getUser: vi.fn(async (clerkId: string) => {
                return {
                    id: clerkId,
                    firstName: 'Mocked',
                    lastName: 'User',
                    emailAddresses: [{ emailAddress: mockEmail }],
                    primaryEmailAddress: { emailAddress: mockEmail },
                }
            }),
            createUser: vi.fn(async () => ({ id: '1234' })),
            deleteUser: vi.fn(async (clerkId: string) => ({ id: clerkId, deleted: true })),
            getOrganizationMembershipList: vi.fn().mockResolvedValue({ data: [] }),
        },
    }
    const useUserReturn = {
        isSignedIn: true,
        isLoaded: true,
        user: userProperties,
    }
    ;(useParams as Mock).mockReturnValue({
        orgSlug: values.orgSlug,
    })
    ;(useUser as Mock).mockReturnValue(useUserReturn)
    client.mockResolvedValue(clientMocks)
    ;(useClerk as Mock).mockReturnValue({
        isLoaded: true,
        signOut: vi.fn(),
    })
    const factorVerificationAge = values.factorVerificationAge === undefined ? [0, 0] : values.factorVerificationAge
    ;(useSession as Mock).mockReturnValue({
        isLoaded: true,
        isSignedIn: true,
        session: { id: `sess_${values.clerkUserId}`, factorVerificationAge },
    })
    ;(useAuth as Mock).mockReturnValue({
        isLoaded: true,
    })
    auth.mockImplementation(() => ({
        orgSlug: values.orgSlug,
        sessionClaims: {
            unsafeMetadata,
            userMetadata: publicMetadata,
            fva: factorVerificationAge ?? undefined,
        },
        factorVerificationAge,
        userId: values.clerkUserId,
    }))

    return { client: clientMocks, auth, useUserReturn, orgs: fakeOrgs }
}

type CreateMockUserSessionOptions = {
    user: {
        id: string
        clerkId: string
        isSiAdmin?: boolean
    }
    orgs: Array<{
        id: string
        slug: string
        type: 'enclave' | 'lab'
        isAdmin?: boolean
    }>
}

export const createMockUserSession = (options: CreateMockUserSessionOptions) => {
    const orgsRecord: Record<string, { id: string; slug: string; type: 'enclave' | 'lab'; isAdmin: boolean }> = {}

    for (const org of options.orgs) {
        orgsRecord[org.slug] = {
            id: org.id,
            slug: org.slug,
            type: org.type,
            isAdmin: org.isAdmin ?? false,
        }
    }

    return {
        user: {
            id: options.user.id,
            clerkUserId: options.user.clerkId,
            isSiAdmin: options.user.isSiAdmin ?? false,
        },
        orgs: orgsRecord,
    }
}

const clerkResult = () => vi.fn().mockResolvedValue({ error: null })

const createMockSignIn = () => ({
    id: null as string | null,
    status: 'needs_identifier',
    supportedSecondFactors: [] as Array<{ strategy: string; safeIdentifier?: string }>,
    identifier: null as string | null,
    createdSessionId: null as string | null,
    firstFactorVerification: { status: null as string | null },
    password: clerkResult(),
    create: clerkResult(),
    finalize: clerkResult(),
    resetPasswordEmailCode: { sendCode: clerkResult(), verifyCode: clerkResult(), submitPassword: clerkResult() },
    mfa: {
        sendPhoneCode: clerkResult(),
        verifyPhoneCode: clerkResult(),
        verifyTOTP: clerkResult(),
        verifyBackupCode: clerkResult(),
    },
})

export type MockSignIn = ReturnType<typeof createMockSignIn>

type MockSignInOverrides = Partial<Omit<MockSignIn, 'mfa' | 'resetPasswordEmailCode'>> & {
    mfa?: Partial<MockSignIn['mfa']>
    resetPasswordEmailCode?: Partial<MockSignIn['resetPasswordEmailCode']>
}

// Configures the signals useSignIn() and returns its signIn, which tests mutate (status) and assert on.
export const mockSignIn = ({ mfa, resetPasswordEmailCode, ...overrides }: MockSignInOverrides = {}) => {
    const defaults = createMockSignIn()
    const signIn: MockSignIn = {
        ...defaults,
        ...overrides,
        mfa: { ...defaults.mfa, ...mfa },
        resetPasswordEmailCode: { ...defaults.resetPasswordEmailCode, ...resetPasswordEmailCode },
    }
    ;(useSignIn as Mock).mockReturnValue({
        signIn,
        errors: { fields: { identifier: null, password: null, code: null }, raw: null, global: null },
        fetchStatus: 'idle',
    })
    return signIn
}

// A signals method that moves the mocked sign-in to `status`, as the real resource does in place.
export const advancesSignIn = (signIn: MockSignIn, status: string, sessionId = 'session-id') =>
    vi.fn(async () => {
        signIn.status = status
        if (status === 'complete') signIn.createdSessionId = sessionId
        return { error: null }
    })

export const clerkApiResponseError = (code: string, message = code, longMessage?: string) => ({
    errors: [{ code, message, longMessage }],
})

export const clerkApiError = (code: string, message = code, longMessage?: string) => ({
    error: clerkApiResponseError(code, message, longMessage),
})
