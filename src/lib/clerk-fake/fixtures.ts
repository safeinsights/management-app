import { publicMetadata } from '@/lib/clerk'

// Mirrors the DB seed in src/database/seeds/1743608138837_test_users.ts; update this table
// when that seed changes.

export type FakeRole = 'admin' | 'researcher' | 'reviewer' | 'legal' | 'profile'

export type FakeOrg = {
    id: string
    slug: string
    type: 'enclave' | 'lab'
    isAdmin: boolean
}

export type FakeFixture = {
    role: FakeRole
    userId: string
    clerkId: string
    email: string
    // Verified addresses linked to the account besides its primary one.
    extraEmails?: string[]
    firstName: string
    lastName: string
    orgs: Record<string, FakeOrg>
    backupCodeEnabled?: boolean
}

const ORG = {
    safeInsights: { id: '00000000-0000-4000-8000-000000000101', slug: 'safe-insights', type: 'enclave' } as const,
    openstax: { id: '00000000-0000-4000-8000-000000000103', slug: 'openstax', type: 'enclave' } as const,
    openstaxLab: { id: '00000000-0000-4000-8000-000000000104', slug: 'openstax-lab', type: 'lab' } as const,
    reviewerIsOrgAdmin: {
        id: '00000000-0000-4000-8000-000000000106',
        slug: 'reviewer-is-org-admin',
        type: 'enclave',
    } as const,
}

const org = (base: { id: string; slug: string; type: 'enclave' | 'lab' }, isAdmin: boolean): FakeOrg => ({
    ...base,
    isAdmin,
})

export const ROLE_FIXTURES: Record<FakeRole, FakeFixture> = {
    admin: {
        role: 'admin',
        userId: '00000000-0000-4000-8000-000000000001',
        clerkId: 'test-clerk-admin',
        email: 'si-adm-tester-dbfyq3@mailinator.com',
        firstName: 'Test Admin',
        lastName: 'User',
        orgs: {
            'safe-insights': org(ORG.safeInsights, true),
            openstax: org(ORG.openstax, true),
            'openstax-lab': org(ORG.openstaxLab, true),
        },
    },
    researcher: {
        role: 'researcher',
        userId: '00000000-0000-4000-8000-000000000002',
        clerkId: 'test-clerk-researcher',
        email: 'si-research-tester-dbfyq3@mailinator.com',
        firstName: 'Test Researcher',
        lastName: 'User',
        orgs: {
            'openstax-lab': org(ORG.openstaxLab, false),
        },
    },
    reviewer: {
        role: 'reviewer',
        userId: '00000000-0000-4000-8000-000000000003',
        clerkId: 'test-clerk-reviewer',
        email: 'si-member-tester-dbfyq3@mailinator.com',
        firstName: 'Test Reviewer',
        lastName: 'User',
        orgs: {
            openstax: org(ORG.openstax, false),
            'reviewer-is-org-admin': org(ORG.reviewerIsOrgAdmin, true),
        },
    },
    // Reserved for the legal-acknowledgement spec: outstanding Terms of Service are global, so
    // this role isolates acknowledgement state from every other spec.
    legal: {
        role: 'legal',
        userId: '00000000-0000-4000-8000-000000000004',
        clerkId: 'test-clerk-legal',
        email: 'si-legal-tester-dbfyq3@mailinator.com',
        firstName: 'Test Legal',
        lastName: 'User',
        orgs: {
            'openstax-lab': org(ORG.openstaxLab, false),
        },
    },
    // Reserved for the professional profile spec: choosing another primary email rewrites
    // user.email, which must not reach a user that parallel specs share.
    profile: {
        role: 'profile',
        userId: '00000000-0000-4000-8000-000000000005',
        clerkId: 'test-clerk-profile',
        email: 'si-profile-tester-dbfyq3@mailinator.com',
        extraEmails: ['si-profile-alt-tester-dbfyq3@mailinator.com'],
        firstName: 'Test Researcher',
        lastName: 'User',
        orgs: {
            'openstax-lab': org(ORG.openstaxLab, false),
        },
    },
}

export const FAKE_ROLES = Object.keys(ROLE_FIXTURES) as FakeRole[]

export function isFakeRole(value: string | undefined | null): value is FakeRole {
    return !!value && (FAKE_ROLES as string[]).includes(value)
}

export function fixtureForRole(role: string | undefined | null): FakeFixture | null {
    return isFakeRole(role) ? ROLE_FIXTURES[role] : null
}

export function fixtureForEmail(email: string | undefined | null): FakeFixture | null {
    if (!email) return null
    const lower = email.toLowerCase()
    return FAKE_ROLES.map((r) => ROLE_FIXTURES[r]).find((f) => f.email.toLowerCase() === lower) ?? null
}

// Shape must stay identical to tests/unit/clerk.ts mockClerkSession() and
// src/server/clerk.ts calculateUserPublicMetadata().
export function buildV3Metadata(fixture: FakeFixture): UserInfo {
    return {
        format: 'v3',
        user: { id: fixture.userId },
        teams: null,
        orgs: Object.fromEntries(
            Object.entries(fixture.orgs).map(([slug, o]) => [
                slug,
                { id: o.id, slug: o.slug, type: o.type, isAdmin: o.isAdmin },
            ]),
        ),
    }
}

// Mirrors production, where publicMetadata (and so the session token) leaves orgs out (OTTER-752).
export function buildSessionClaimsMetadata(fixture: FakeFixture): UserPublicMetadata {
    return publicMetadata({ user: { id: fixture.userId } })
}

export function defaultOrgSlug(fixture: FakeFixture): string {
    return Object.keys(fixture.orgs)[0]
}
