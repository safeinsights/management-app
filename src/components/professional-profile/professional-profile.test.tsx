import { notifications } from '@mantine/notifications'
import { clerkClient } from '@clerk/nextjs/server'
import dayjs from 'dayjs'
import {
    db,
    describe,
    expect,
    insertTestResearcherProfile,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    userEvent,
    vi,
    waitFor,
} from '@/tests/unit.helpers'
import ResearcherProfilePage from '@/app/researcher/profile/page'
import logger from '@/lib/logger'
import { PROFILE_REQUIRED_ERRORS } from '@/schema/researcher-profile'

// A complete profile from the old page: valid, but never saved on the new one.
const insertUnsavedProfile = async (userId: string) => {
    await insertTestResearcherProfile({
        userId,
        education: {
            institution: 'Rice University',
            degree: 'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
            fieldOfStudy: 'Learning Sciences',
        },
        positions: [{ affiliation: 'Rice University', position: 'Research Scientist' }],
    })
    await db
        .updateTable('researcherProfile')
        .set({ professionalBackgroundUrl: 'https://orcid.org/0000-0000-0000-0000' })
        .where('userId', '=', userId)
        .execute()
}

const insertSavedProfile = async (userId: string, savedAt = new Date('2026-03-05T12:00:00Z')) => {
    await insertUnsavedProfile(userId)
    await db.updateTable('researcherProfile').set({ savedAt }).where('userId', '=', userId).execute()
}

const mockClerkEmails = async (emails: string[], primary = emails[0]) => {
    const client = await clerkClient()
    vi.mocked(client.users.getUser).mockResolvedValue({
        emailAddresses: emails.map((emailAddress) => ({
            id: `id-${emailAddress}`,
            emailAddress,
            verification: { status: 'verified' },
        })),
        primaryEmailAddressId: `id-${primary}`,
    } as never)
    return client
}

const savedAtFor = async (userId: string) =>
    (await db.selectFrom('researcherProfile').select('savedAt').where('userId', '=', userId).executeTakeFirstOrThrow())
        .savedAt

const button = (name: string) => screen.queryByRole('button', { name })

const renderProfile = async (fullName: string) => {
    renderWithProviders(<ResearcherProfilePage />)
    await screen.findByRole('heading', { name: fullName, level: 2 })
}

describe('professional profile page', () => {
    it('opens a profile that was never saved in edit mode with a single Save button', async () => {
        const { user } = await mockSessionWithTestData({ orgType: 'lab' })
        await insertUnsavedProfile(user.id)

        await renderProfile(`${user.firstName} ${user.lastName}`)

        expect(screen.getByText(user.email!)).toBeDefined()
        expect(button('Save')).not.toBeNull()
        expect(button('Cancel')).toBeNull()
        expect(button('Edit profile')).toBeNull()
        expect(screen.queryByText(/Last updated/)).toBeNull()
    })

    it('opens a saved profile in view mode with its last updated date', async () => {
        const { user } = await mockSessionWithTestData({ orgType: 'lab' })
        await insertSavedProfile(user.id)

        await renderProfile(`${user.firstName} ${user.lastName}`)

        expect(button('Edit profile')).not.toBeNull()
        expect(screen.getByText('Last updated March 05, 2026')).toBeDefined()
        expect(button('Save')).toBeNull()
        expect(button('Save changes')).toBeNull()
    })

    it('switches to edit mode on Edit profile and back on Cancel', async () => {
        const { user } = await mockSessionWithTestData({ orgType: 'lab' })
        await insertSavedProfile(user.id)
        await renderProfile(`${user.firstName} ${user.lastName}`)

        await userEvent.click(screen.getByRole('button', { name: 'Edit profile' }))

        expect(button('Edit profile')).toBeNull()
        expect(button('Save changes')).not.toBeNull()
        expect(screen.getByText('Last updated March 05, 2026')).toBeDefined()

        await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

        expect(button('Edit profile')).not.toBeNull()
        expect(button('Save changes')).toBeNull()
    })

    it('saves, shows the saving state, then switches to view mode with a toast', async () => {
        const { user } = await mockSessionWithTestData({ orgType: 'lab' })
        await insertUnsavedProfile(user.id)
        await renderProfile(`${user.firstName} ${user.lastName}`)

        await userEvent.click(screen.getByRole('button', { name: 'Save' }))

        expect(await screen.findByRole('button', { name: 'Saving…' })).toHaveProperty('disabled', true)
        await screen.findByRole('button', { name: 'Edit profile' })
        expect(notifications.show).toHaveBeenCalledWith(expect.objectContaining({ title: 'Profile saved' }))
        expect(screen.getByText(`Last updated ${dayjs().format('MMMM DD, YYYY')}`)).toBeDefined()
        expect(await savedAtFor(user.id)).toBeInstanceOf(Date)
    })

    it('keeps edit mode and shows the failure toast when the save fails', async () => {
        const { user } = await mockSessionWithTestData({ orgType: 'lab' })
        await insertUnsavedProfile(user.id)
        await renderProfile(`${user.firstName} ${user.lastName}`)
        const client = await clerkClient()
        vi.mocked(client.users.getUser).mockRejectedValueOnce(new Error('Clerk is down'))
        vi.spyOn(logger, 'error').mockImplementation(() => undefined)

        await userEvent.click(screen.getByRole('button', { name: 'Save' }))

        await waitFor(() =>
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({ title: 'Profile could not be saved. Try again.' }),
            ),
        )
        expect(await screen.findByRole('button', { name: 'Save' })).toHaveProperty('disabled', false)
        expect(await savedAtFor(user.id)).toBeNull()
    })

    it('shows the failure toast when a single-address account gets an email error from the save', async () => {
        const { user } = await mockSessionWithTestData({ orgType: 'lab' })
        await insertUnsavedProfile(user.id)
        await mockClerkEmails([user.email!])
        await renderProfile(`${user.firstName} ${user.lastName}`)
        // A second address verified after the page loaded makes the save ask for a choice.
        await mockClerkEmails([user.email!, 'second@example.org'])

        await userEvent.click(screen.getByRole('button', { name: 'Save' }))

        await waitFor(() =>
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({ title: 'Profile could not be saved. Try again.' }),
            ),
        )
        expect(await savedAtFor(user.id)).toBeNull()
    })

    it('asks an account with several addresses to choose one, and focuses the select on Save', async () => {
        window.HTMLElement.prototype.scrollIntoView = vi.fn()
        const { user } = await mockSessionWithTestData({ orgType: 'lab' })
        await insertUnsavedProfile(user.id)
        await mockClerkEmails([user.email!, 'second@example.org'])
        await renderProfile(`${user.firstName} ${user.lastName}`)

        const select = screen.getByRole('combobox', { name: /Email address/ })
        expect(select).toHaveProperty('value', '')
        expect(screen.getByText('Select a primary email address to be shown to Data Partners')).toBeDefined()

        await userEvent.click(screen.getByRole('button', { name: 'Save' }))

        expect(await screen.findByText(PROFILE_REQUIRED_ERRORS.email)).toBeDefined()
        expect(select.getAttribute('aria-invalid')).toBe('true')
        expect(select.getAttribute('aria-describedby')).toBeTruthy()
        expect(document.activeElement).toBe(select)
        expect(await savedAtFor(user.id)).toBeNull()
    })

    it('makes the chosen address primary and clears the error once one is picked', async () => {
        window.HTMLElement.prototype.scrollIntoView = vi.fn()
        const { user } = await mockSessionWithTestData({ orgType: 'lab' })
        await insertUnsavedProfile(user.id)
        const client = await mockClerkEmails([user.email!, 'second@example.org'])
        await renderProfile(`${user.firstName} ${user.lastName}`)
        await userEvent.click(screen.getByRole('button', { name: 'Save' }))
        await screen.findByText(PROFILE_REQUIRED_ERRORS.email)

        await userEvent.click(screen.getByRole('combobox', { name: /Email address/ }))
        await userEvent.click(await screen.findByRole('option', { name: 'second@example.org' }))

        expect(screen.queryByText(PROFILE_REQUIRED_ERRORS.email)).toBeNull()

        await userEvent.click(screen.getByRole('button', { name: 'Save' }))

        await screen.findByRole('button', { name: 'Edit profile' })
        expect(client.users.updateUser).toHaveBeenCalledWith(user.clerkId, {
            primaryEmailAddressID: 'id-second@example.org',
        })
    })

    it('shows the primary address in the select once the profile has been saved', async () => {
        const { user } = await mockSessionWithTestData({ orgType: 'lab' })
        await insertSavedProfile(user.id)
        await mockClerkEmails([user.email!, 'second@example.org'], 'second@example.org')
        await renderProfile(`${user.firstName} ${user.lastName}`)

        expect(screen.getByText('second@example.org')).toBeDefined()
        expect(screen.queryByRole('combobox', { name: /Email address/ })).toBeNull()

        await userEvent.click(screen.getByRole('button', { name: 'Edit profile' }))

        expect(screen.getByRole('combobox', { name: /Email address/ })).toHaveProperty('value', 'second@example.org')
    })
})
