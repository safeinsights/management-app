// vi.mock is hoisted only when vi comes straight from vitest.
import { vi } from 'vitest'
import { clerkClient } from '@clerk/nextjs/server'
import { memoryRouter } from 'next-router-mock'
import { db } from '@/database'
import { readJoinedOrg } from '@/lib/joined-org'
import { Routes } from '@/lib/routes'
import {
    actionResult,
    advancesSignIn,
    beforeEach,
    createFakeClerkOrgs,
    describe,
    expect,
    faker,
    findFieldErrorShownOnce,
    getAuditEntries,
    insertTestOrg,
    it,
    type Mock,
    mockClerkSession,
    mockSessionWithTestData,
    mockSignIn,
    renderWithProviders,
    resetLegalDocuments,
    screen,
    testUploadFile,
    userEvent,
    waitFor,
} from '@/tests/unit.helpers'
import { flushDeferred } from '@/tests/vitest.setup'
import {
    createLegalDocumentDraftAction,
    publishLegalDocumentVersionAction,
} from '@/server/actions/legal-document.actions'
import { SetupAccountForm } from './setup-account-form'

vi.mock('@/server/aws', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/server/aws')>()
    return {
        ...actual,
        signedUrlForFile: vi.fn(async () => 'https://mock-signed-url.example.com/file'),
        storeS3File: vi.fn(),
    }
})

const { fetchFileContents } = vi.hoisted(() => ({ fetchFileContents: vi.fn() }))

vi.mock('@/server/storage', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/server/storage')>()),
    fetchFileContents,
}))

const TERMS_BODY = 'The published terms.'

beforeEach(async () => {
    await resetLegalDocuments()
})

const publishTos = async () => {
    await mockSessionWithTestData({ isSiAdmin: true })
    const { version } = actionResult(
        await createLegalDocumentDraftAction({ type: 'TOS', file: testUploadFile('terms.md') }),
    )
    return actionResult(await publishLegalDocumentVersionAction({ versionId: version.id }))
}

// Need a real invite in the db in order to retrieve ROPA/DOPA docs
const createInvite = async (orgId: string) => {
    const { user } = await mockSessionWithTestData({ isSiAdmin: true })
    const invite = await db
        .insertInto('pendingUser')
        .values({
            orgId,
            email: faker.internet.email({ provider: 'test.com' }),
            isAdmin: false,
            invitedByUserId: user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    return invite.id
}

const inviteWithParticipationAgreement = async () => {
    await mockSessionWithTestData({ isSiAdmin: true })
    const org = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
    const { version } = actionResult(
        await createLegalDocumentDraftAction({ type: 'ROPA', orgId: org.id, file: testUploadFile('ropa.pdf') }),
    )
    actionResult(await publishLegalDocumentVersionAction({ versionId: version.id, signedAt: '2026-07-27' }))
    return await createInvite(org.id)
}

const inviteWithoutParticipationAgreement = async () => {
    const org = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
    return await createInvite(org.id)
}

const renderForm = (inviteId: string) =>
    renderWithProviders(<SetupAccountForm inviteId={inviteId} email="invitee@test.com" orgName="Openstax Lab" />)

const fillNameAndPassword = async () => {
    await userEvent.type(screen.getByLabelText('First name'), 'Test')
    await userEvent.type(screen.getByLabelText('Last name'), 'User')
    await userEvent.type(screen.getByLabelText('Enter password'), 'Testing1234!')
    await userEvent.type(screen.getByLabelText('Confirm password'), 'Testing1234!')
}

const fillValidForm = async () => {
    await fillNameAndPassword()
    for (const checkbox of screen.getAllByRole('checkbox')) {
        await userEvent.click(checkbox)
    }
}

const participationCheckbox = () =>
    screen.getByRole('checkbox', { name: /Research Organization Participation Agreement/ })

// The label names whatever is published, which other test files can change mid-run.
const findTermsCheckbox = () => screen.findByRole('checkbox', { name: /Terms of Service/ })

const createAccountButton = () => screen.getByRole('button', { name: 'Create account' })

describe('SetupAccountForm legal documents', () => {
    it('shows the tos and the participation agreement, and lets a completed form through', async () => {
        fetchFileContents.mockImplementation(async () => new Blob([TERMS_BODY]))
        await publishTos()
        const inviteId = await inviteWithParticipationAgreement()

        renderForm(inviteId)

        expect(await findTermsCheckbox()).toBeDefined()
        // The participation agreement is a pdf, shown as a link the invitee agrees to.
        expect(await screen.findByRole('link', { name: 'Research Organization Participation Agreement' })).toBeDefined()
        await fillValidForm()

        await waitFor(() => expect(createAccountButton()).toBeEnabled())
        // Loaded by now, and linked to its own page rather than shown inline.
        expect(screen.queryByText(TERMS_BODY)).not.toBeInTheDocument()
    })

    it('lets a completed form through when the org has no participation agreement', async () => {
        fetchFileContents.mockImplementation(async () => new Blob([TERMS_BODY]))
        await publishTos()
        const inviteId = await inviteWithoutParticipationAgreement()

        renderForm(inviteId)

        expect(await findTermsCheckbox()).toBeDefined()
        expect(
            screen.queryByRole('link', { name: 'Research Organization Participation Agreement' }),
        ).not.toBeInTheDocument()
        await fillValidForm()

        await waitFor(() => expect(createAccountButton()).toBeEnabled())
    })

    // The conditional schema must relax the participation tick only for orgs that have no
    // agreement -- an org that has one is still owed it.
    it('blocks submission until an existing participation agreement is ticked', async () => {
        fetchFileContents.mockImplementation(async () => new Blob([TERMS_BODY]))
        await publishTos()
        const inviteId = await inviteWithParticipationAgreement()

        renderForm(inviteId)

        expect(await findTermsCheckbox()).toBeDefined()
        await fillNameAndPassword()
        await userEvent.click(screen.getByRole('checkbox', { name: /Terms of Service/ }))

        expect(createAccountButton()).toBeDisabled()

        await userEvent.click(participationCheckbox())
        await waitFor(() => expect(createAccountButton()).toBeEnabled())
    })

    // A failed load leaves no versions to record, so a tick must not create an account.
    it('refuses to submit when the documents cannot be loaded, and says so', async () => {
        fetchFileContents.mockImplementation(async () => {
            throw new Error('S3 is unavailable')
        })
        await publishTos()
        const inviteId = await inviteWithoutParticipationAgreement()

        renderForm(inviteId)

        expect(await screen.findByText(/There was an error loading the document/)).toBeDefined()
        await fillValidForm()

        expect(createAccountButton()).toBeDisabled()
    })
})

describe('SetupAccountForm fields', () => {
    it('leaves the fields without placeholders and keeps the invited email read-only', async () => {
        fetchFileContents.mockImplementation(async () => new Blob([TERMS_BODY]))
        await publishTos()
        const inviteId = await inviteWithoutParticipationAgreement()

        renderForm(inviteId)

        for (const label of ['First name', 'Last name', 'Enter password', 'Confirm password']) {
            expect(screen.getByLabelText(label)).not.toHaveAttribute('placeholder')
        }
        // Read-only rather than disabled, so the invited address keeps primary text.
        expect(screen.getByLabelText('Email')).toHaveAttribute('readonly')
        expect(screen.getByLabelText('Email')).toBeEnabled()
    })
})

describe('SetupAccountForm field errors', () => {
    it('shows each field error one time, with the error icon', async () => {
        fetchFileContents.mockImplementation(async () => new Blob([TERMS_BODY]))
        await publishTos()
        const inviteId = await inviteWithoutParticipationAgreement()

        renderForm(inviteId)

        await userEvent.type(screen.getByLabelText('First name'), 'A')
        await userEvent.type(screen.getByLabelText('Last name'), 'User')
        await userEvent.type(screen.getByLabelText('Enter password'), 'Testing1234!')
        await userEvent.type(screen.getByLabelText('Confirm password'), 'Testing1234?')
        await userEvent.tab()

        for (const message of ['Name must be 2-50 characters', 'Passwords do not match. Please re-enter them.']) {
            await findFieldErrorShownOnce(message)
        }
    })
})

// A fresh invitee has no Clerk account yet, so the create action makes one.
const mockNewClerkAccount = () => {
    ;(clerkClient as unknown as Mock).mockResolvedValue({
        users: {
            getUserList: vi.fn(async () => ({ totalCount: 0, data: [] })),
            createUser: vi.fn(async () => ({ id: `user_${faker.string.alpha(10)}`, emailAddresses: [] })),
            updateUser: vi.fn(async () => ({})),
            updateUserMetadata: vi.fn(async () => ({})),
            getUser: vi.fn(async () => ({ publicMetadata: {} })),
        },
        emailAddresses: { updateEmailAddress: vi.fn(async () => ({})) },
        organizations: createFakeClerkOrgs().api,
    })
}

const findInvitee = (inviteId: string) =>
    db
        .selectFrom('pendingUser')
        .innerJoin('user', 'user.id', 'pendingUser.claimedByUserId')
        .innerJoin('org', 'org.id', 'pendingUser.orgId')
        .select(['user.id', 'user.clerkId', 'user.email', 'org.slug'])
        .where('pendingUser.id', '=', inviteId)
        .executeTakeFirstOrThrow()

// As in Clerk, finalize() makes the new account the live session.
const finalizeAsInvitee = (inviteId: string) =>
    vi.fn(async () => {
        const invitee = await findInvitee(inviteId)
        mockClerkSession({
            userId: invitee.id,
            clerkUserId: invitee.clerkId,
            email: invitee.email ?? undefined,
            orgSlug: invitee.slug,
        })
        return { error: null }
    })

describe('SetupAccountForm sign-in', () => {
    it('signs the new account in, records the login and sends it to MFA setup', async () => {
        fetchFileContents.mockImplementation(async () => new Blob([TERMS_BODY]))
        await publishTos()
        const inviteId = await inviteWithoutParticipationAgreement()
        mockNewClerkAccount()
        const signIn = mockSignIn()
        signIn.password = advancesSignIn(signIn, 'complete')
        signIn.finalize = finalizeAsInvitee(inviteId)

        renderForm(inviteId)
        expect(await findTermsCheckbox()).toBeDefined()
        await fillValidForm()
        await waitFor(() => expect(createAccountButton()).toBeEnabled())
        await userEvent.click(createAccountButton())

        await waitFor(() => expect(memoryRouter.asPath).toBe(Routes.accountMfa))
        expect(signIn.password).toHaveBeenCalledWith({ identifier: 'invitee@test.com', password: 'Testing1234!' })
        expect(signIn.finalize).toHaveBeenCalledOnce()
        expect(readJoinedOrg()).toEqual({ orgName: 'Openstax Lab' })

        await flushDeferred()
        const invitee = await findInvitee(inviteId)
        const events = (await getAuditEntries(invitee.id, 'USER')).map((entry) => entry.eventType)
        expect(events).toContain('LOGGED_IN')
    })
})
