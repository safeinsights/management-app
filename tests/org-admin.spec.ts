import { faker } from '@faker-js/faker'
import { Routes } from '@/lib/routes/definitions'
import {
    authFileFor,
    expect,
    expectLegalLayoutToMatchDesign,
    LEGAL_DESIGN_VIEWPORT,
    goto,
    pressTab,
    test,
    TestingUsers,
    visitAsRole,
    path,
    type Page,
} from './e2e.helpers'
import { REVIEWER_ADMIN_ORG_SLUG, SEEDED_TOS_V2_BODY } from './e2e.seed'
import { JOINED_ORG_STORAGE_KEY, type JoinedOrg } from '@/lib/joined-org'
import { fileURLToPath } from 'url'

// Reviewer is the org admin for `reviewer-is-org-admin`.
test.use({ storageState: authFileFor('reviewer') })

// The flag is written on a page without the banner. A dashboard still loading its session mounts
// the banner after the write, which reads and clears the flag before the visit under test.
async function openDashboardAfterJoining(page: Page, joined: JoinedOrg) {
    await visitAsRole(page, Routes.support)
    await page.evaluate(
        ([key, value]) => sessionStorage.setItem(key, value),
        [JOINED_ORG_STORAGE_KEY, JSON.stringify(joined)],
    )
    await goto(page, Routes.dashboard)
}

test.describe('Organization Admin', () => {
    test('can invite users and the invitation can be accepted', async ({ page }) => {
        const uniqueSuffix = Date.now().toString(36)
        const email = `test-invite-${uniqueSuffix}@test.com`

        await visitAsRole(page, Routes.adminTeam({ orgSlug: REVIEWER_ADMIN_ORG_SLUG }))

        // The users table loads client-side, so its rows only show once the page has hydrated and the
        // invite button responds to a click.
        await expect(page.getByRole('cell', { name: TestingUsers.reviewer.identifier })).toBeVisible()

        await page.getByRole('button', { name: /invite people/i }).click()
        await expect(page.getByRole('dialog', { name: /invite others to join your team/i })).toBeVisible()
        await page.getByLabel(/email/i).fill('not an email')
        await pressTab(page)
        await expect(page.getByText(/invalid email address/i)).toBeVisible()

        await page.getByLabel(/email/i).fill(email)
        await pressTab(page)

        await expect(page.getByText(/a permission must be selected/i)).toBeVisible()

        await page.getByLabel('Administrator (manages org-level settings and contributors)').click()

        await page.getByRole('button', { name: /send invitation/i }).click()
        await expect(page.getByText(/invitation sent successfully/i)).toBeVisible()

        await page.getByRole('button', { name: /continue to invite people/i }).click()

        const pendingPanel = page.getByTestId('pending-invites')
        await expect(pendingPanel.getByText(email)).toBeVisible()

        const btn = page.getByTestId(`re-invite-${email}`)
        const inviteId = (await btn.getAttribute('data-pending-id'))!
        await btn.click()

        await expect(page.getByText(`${email} has been re-invited`)).toBeVisible()

        await goto(page, Routes.accountInvitation({ inviteId }))
        await expect(page.getByText('You must be signed out to accept invitations', { exact: true })).toBeVisible()
        await page.getByRole('button', { name: /sign out/i }).click()

        const createAccountBtn = page.getByRole('link', { name: /create new account/i })
        await expect(createAccountBtn).toBeVisible()
        await createAccountBtn.click()
        await page.waitForURL(Routes.accountInvitationSignup({ inviteId }))

        await page.getByLabel(/first name/i).fill(faker.person.firstName())
        await page.getByLabel(/last name/i).fill(faker.person.lastName())

        const validPassword = 'TestPass1*'
        await page.getByLabel(/^enter password$/i).fill(validPassword)
        await page.getByLabel(/confirm password/i).fill(validPassword)

        // Still signed out, so this also checks the page is public.
        const termsPage = await page.context().newPage()
        await goto(termsPage, Routes.termsOfService)
        await expect(termsPage.getByText(SEEDED_TOS_V2_BODY)).toBeVisible()
        await termsPage.close()

        await expect(page.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute(
            'href',
            Routes.termsOfService,
        )
        await page.getByRole('checkbox', { name: 'I agree to the Terms of Service and Privacy Notice.' }).check()

        const submitBtn = page.getByRole('button', { name: /create account/i })
        await expect(submitBtn).toBeEnabled()
        await submitBtn.click()

        // The CI Clerk instance enforces a second factor at first sign-in, so signup ends in
        // an actionable error rather than a completed session (see PR #742).
        await expect(page.getByText(/multi-factor authentication is required before you can sign in/i)).toBeVisible()
    })

    test('shows a confirmation banner on the dashboard after joining an org', async ({ page }) => {
        const orgName = `OpenStax Research Lab ${Date.now().toString(36)}`

        await openDashboardAfterJoining(page, { orgName })
        const banner = page.getByTestId('joined-org-banner')
        await expect(banner).toBeVisible()
        await expect(banner).toContainText(`You have been added to ${orgName}.`)

        await goto(page, Routes.dashboard)
        await expect(page.getByTestId('joined-org-banner')).toBeHidden()
    })

    test('names the linked address in the dashboard banner after an email link', async ({ page }) => {
        const orgName = `OpenStax Research Lab ${Date.now().toString(36)}`
        const linkedEmail = 'invited@example.com'

        await openDashboardAfterJoining(page, { orgName, linkedEmail })
        const banner = page.getByTestId('joined-org-banner')
        await expect(banner).toBeVisible()
        await expect(banner).toContainText(
            `You have been added to ${orgName} and ${linkedEmail} is now linked to your account.`,
        )
    })

    test('org admin can create and edit code environment starter code', async ({ page }) => {
        await visitAsRole(page, Routes.adminSettings({ orgSlug: REVIEWER_ADMIN_ORG_SLUG }))

        await expect(page).toHaveURL(Routes.adminSettings({ orgSlug: REVIEWER_ADMIN_ORG_SLUG }))

        await expect(page.getByRole('heading', { name: /settings/i })).toBeVisible()
        await expect(page.getByRole('heading', { name: /code environments/i })).toBeVisible()

        const codeEnvName = `E2E Code Env ${faker.string.alpha(6)}`
        const codeEnvIdentifier = `e2e_${faker.string.alpha(6).toLowerCase()}`

        // A React Query refetch of the org's code-env list can detach the button mid-click,
        // so retry until the modal actually opens.
        const addButton = page.getByRole('button', { name: /add code environment/i })
        const addHeading = page.getByRole('heading', { name: /add code environment/i })
        await expect(async () => {
            await addButton.click()
            await expect(addHeading).toBeVisible()
        }).toPass()

        await page.getByLabel(/identifier/i).fill(codeEnvIdentifier)
        await page.getByRole('textbox', { name: /^name$/i }).fill(codeEnvName)
        await page.getByPlaceholder(/extension/i).fill('r')
        await page.getByPlaceholder(/command.*%f/i).fill('Rscript %f')
        await page.getByLabel(/add command line/i).click()
        await page.getByLabel(/url to code environment/i).fill('example.com/e2e-code-env:latest')

        await expect(page.getByRole('combobox', { name: /language/i })).toHaveValue('R')

        const __filename = fileURLToPath(import.meta.url)
        const __dirname = path.dirname(__filename)
        const starterPath = path.join(__dirname, 'assets', 'main.r')

        const fileInput = page.locator('input[type="file"]').first()
        await fileInput.setInputFiles(starterPath)

        await page.getByRole('button', { name: /save code environment/i }).click()

        await expect(page.getByRole('dialog', { name: /add code environment/i })).toBeHidden()

        await expect(page.getByText(codeEnvName)).toBeVisible()

        await page.getByRole('button', { name: `Edit ${codeEnvName}`, exact: true }).click()

        const editDialog = page.getByRole('dialog', { name: /edit code environment/i })
        await expect(editDialog).toBeVisible()

        const updatedName = `${codeEnvName} Updated`
        await editDialog.getByRole('textbox', { name: /^name$/i }).fill(updatedName)

        await editDialog.getByRole('button', { name: /update code environment/i }).click()

        await expect(editDialog).toBeHidden()

        await expect(page.getByText(updatedName)).toBeVisible()

        await page.getByRole('button', { name: `Details for ${updatedName}`, exact: true }).click()

        // Collapsed rows hide their detail panel, so only this row's starter code button is visible.
        await page.getByRole('button', { name: 'View main.r', exact: true }).click()

        const codeViewerDialog = page.getByRole('dialog', { name: /starter code/i })
        await expect(codeViewerDialog).toBeVisible()
        await expect(codeViewerDialog.locator('code')).toContainText('initialize()')
        await codeViewerDialog.getByRole('button', { name: 'Close' }).click()
        await expect(codeViewerDialog).toBeHidden()

        // Both writes above are in the environment's history, the rename as a field diff.
        await page.getByRole('button', { name: `History for ${updatedName}`, exact: true }).click()
        const historyDialog = page.getByRole('dialog', { name: `History: ${updatedName}` })
        await expect(historyDialog.getByText('Created', { exact: true })).toBeVisible()
        await expect(historyDialog.getByText('Updated', { exact: true })).toBeVisible()
        await expect(historyDialog).toContainText(`Name: ${codeEnvName} → ${updatedName}`)
    })

    // Row content is deliberately not asserted: other specs mutate this org in parallel.
    test('org admin can open the legal center', async ({ page }) => {
        await visitAsRole(page, Routes.adminLegal({ orgSlug: REVIEWER_ADMIN_ORG_SLUG }))

        await expect(page).toHaveURL(Routes.adminLegal({ orgSlug: REVIEWER_ADMIN_ORG_SLUG }))
        await expect(page.getByRole('heading', { name: 'Legal center' })).toBeVisible()
        await expect(page.getByRole('tab', { name: 'Study Agreement' })).toBeVisible()

        const participationTab = page.getByRole('tab', { name: 'Data Organization Participation Agreement' })
        await expect(participationTab).toBeVisible()
        await participationTab.click()
        await expect(page.getByRole('heading', { name: 'Data Organization Participation Agreement' })).toBeVisible()
    })

    test('legal center shows the sort icon beside the column label', async ({ page }) => {
        await visitAsRole(page, Routes.adminLegal({ orgSlug: REVIEWER_ADMIN_ORG_SLUG }))

        const header = page.getByRole('button', { name: /^study title/i })
        const label = header.locator('.mantine-datatable-header-cell-sortable-text')
        const icon = header.getByLabel(/sorted/i)
        await expect(label).toBeVisible()
        await expect(icon).toBeVisible()

        // The label element can stretch up to the icon, so measure where its text actually ends. Read
        // both rects in one evaluate: rows loading in between would resize the columns.
        const gap = await header.evaluate((th) => {
            const text = th.querySelector('.mantine-datatable-header-cell-sortable-text')
            const sortIcon = th.querySelector('[role="img"][aria-label*="sorted" i]')
            if (!text || !sortIcon) return Infinity
            const range = document.createRange()
            range.selectNodeContents(text)
            return sortIcon.getBoundingClientRect().left - range.getBoundingClientRect().right
        })
        expect(gap).toBeGreaterThanOrEqual(0)
        expect(gap).toBeLessThanOrEqual(8)
    })

    test.describe('at the design frame width', () => {
        test.use({ viewport: LEGAL_DESIGN_VIEWPORT })

        test('legal center layout matches the design', async ({ page }) => {
            await visitAsRole(page, Routes.adminLegal({ orgSlug: REVIEWER_ADMIN_ORG_SLUG }))
            await expectLegalLayoutToMatchDesign(page)
        })
    })
})
