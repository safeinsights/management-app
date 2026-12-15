import { buildSessionClaimsMetadata, defaultOrgSlug, type FakeFixture } from './fixtures'

export type FakeUser = ReturnType<typeof buildFakeUser>

// Addresses the app linked during a run. buildFakeUser rebuilds the user on every read, so without
// this a verified address would vanish on the next reload() and the linking flow could never settle.
const linkedEmails = new Map<string, string[]>()

// On globalThis so every server bundle layer sees the choice; a layer that missed it would sync the
// fixture's address back over user.email.
const primaryEmailIds = () => {
    const g = globalThis as { __clerkFakePrimaryEmailIds?: Map<string, string> }
    g.__clerkFakePrimaryEmailIds ??= new Map()
    return g.__clerkFakePrimaryEmailIds
}

export function setFakePrimaryEmail(fixture: FakeFixture, emailAddressId: string) {
    primaryEmailIds().set(fixture.clerkId, emailAddressId)
}

const BACKUP_CODES = ['11111111', '22222222', '33333333']

export function buildFakeUser(fixture: FakeFixture) {
    const emailAddress = fixture.email
    const currentOrgSlug = defaultOrgSlug(fixture)
    const linked = linkedEmails.get(fixture.clerkId) ?? []
    const backupCodeEnabled = fixture.backupCodeEnabled ?? false
    // Like Clerk, an enrollment issues codes only to a user who has none yet.
    const enrollmentCodes = () => (backupCodeEnabled ? {} : { backupCodes: BACKUP_CODES })
    const emailAddresses = [
        { emailAddress, id: `fake-email-${fixture.role}`, verification: { status: 'verified' } },
        ...[...(fixture.extraEmails ?? []), ...linked].map((email) => ({
            emailAddress: email,
            id: `fake-email-${email}`,
            verification: { status: 'verified' },
        })),
    ]
    const primaryEmail =
        emailAddresses.find(({ id }) => id === primaryEmailIds().get(fixture.clerkId)) ?? emailAddresses[0]

    return {
        id: fixture.clerkId,
        banned: false,
        twoFactorEnabled: true,
        backupCodeEnabled,
        firstName: fixture.firstName,
        lastName: fixture.lastName,
        fullName: `${fixture.firstName} ${fixture.lastName}`,
        imageUrl: '',
        primaryEmailAddressId: primaryEmail.id,
        primaryEmailAddress: { emailAddress: primaryEmail.emailAddress },
        emailAddresses,
        phoneNumbers: [] as Array<Record<string, unknown>>,
        publicMetadata: buildSessionClaimsMetadata(fixture),
        unsafeMetadata: { currentOrgSlug } as UserUnsafeMetadata,

        createTOTP: async () => ({
            id: 'fake-totp',
            secret: 'JBSWY3DPEHPK3PXP',
            uri: 'otpauth://totp/e2e?secret=JBSWY3DPEHPK3PXP',
        }),
        verifyTOTP: async () => ({ verified: true, ...enrollmentCodes() }),
        createEmailAddress: async ({ email }: { email: string }) => ({
            id: `fake-email-${email}`,
            emailAddress: email,
            verification: { status: 'unverified' },
            reload: async function () {
                return this
            },
            prepareVerification: async () => {},
            attemptVerification: async () => {
                linkedEmails.set(fixture.clerkId, [...(linkedEmails.get(fixture.clerkId) ?? []), email])
                return { verification: { status: 'verified' } }
            },
            destroy: async () => {},
        }),
        createPhoneNumber: async ({ phoneNumber }: { phoneNumber: string }) => ({
            id: 'fake-phone',
            phoneNumber,
            prepareVerification: async () => {},
            attemptVerification: async () => ({ verification: { status: 'verified' } }),
            setReservedForSecondFactor: async () => enrollmentCodes(),
        }),
        reload: async () => {},
    }
}
