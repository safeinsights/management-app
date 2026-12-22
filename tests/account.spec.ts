import { Routes } from '@/lib/routes/definitions'
import {
    authFileFor,
    CLERK_MFA_CODE,
    expect,
    fillPinInput,
    goto,
    myStudiesLink,
    test,
    TestingUsers,
    visitAsRole,
} from './e2e.helpers'
import { testPublicKeyFingerprint, userPublicKeyFingerprint } from './e2e.seed'

// The account pages outside the study flows: signing out, the security key, and a password reset.

test.describe('signed in', () => {
    test.use({ storageState: authFileFor('reviewer') })

    test('Signing out from the account menu ends the session', async ({ page }) => {
        await visitAsRole(page, Routes.dashboard)
        await page.getByRole('button', { name: 'profile menu' }).click()
        await page.getByRole('button', { name: 'Log out' }).click()
        await page.waitForURL((url) => url.pathname === Routes.accountSignin)
        // The sign-in page has to arrive: Firefox aborts a goto issued while this navigation is in flight.
        await expect(page.getByLabel('email')).toBeVisible()

        // Gone for good: a protected page bounces back to sign-in.
        await page.goto(Routes.dashboard, { waitUntil: 'domcontentloaded' })
        await page.waitForURL((url) => url.pathname === Routes.accountSignin)
    })

    // Backs out at the last step on purpose: every decrypt flow in the suite opens outputs with the
    // fixture key, and global setup would only restore it on the next run.
    test('Regenerating a security key is confirmed before anything changes', async ({ page }) => {
        await visitAsRole(page, Routes.userKey)
        await expect(page.getByRole('heading', { name: 'Existing security key', level: 2 })).toBeVisible()
        await expect(page.getByText(/You generated a security key on/)).toBeVisible()
        await page.getByRole('button', { name: 'Generate new key' }).click()
        const resetDialog = page.getByRole('dialog', { name: 'Confirm key reset' })
        await resetDialog.getByRole('button', { name: 'Generate new key' }).click()
        await page.waitForURL(Routes.accountKeys)

        // The replacement is minted in the browser and shown once; Next asks for a final confirmation.
        await expect(page.getByRole('heading', { name: 'New security key' })).toBeVisible()
        await expect(page.getByText(/-----BEGIN PRIVATE KEY-----/)).toBeVisible()
        await page.getByRole('button', { name: 'Copy key' }).click()
        await page.getByRole('button', { name: 'Next' }).click()
        const confirm = page.getByRole('dialog', { name: 'Confirm key reset' })
        await expect(confirm.getByRole('button', { name: 'Yes, replace my key' })).toBeVisible()
        await confirm.getByRole('button', { name: 'Back' }).click()
        await expect(confirm).toBeHidden()
        expect(await userPublicKeyFingerprint('reviewer')).toBe(testPublicKeyFingerprint())
    })
})

test.describe('signed out', () => {
    test.use({ storageState: { cookies: [], origins: [] } })

    test('A user resets their password and is signed in', async ({ page }) => {
        await goto(page, Routes.accountResetPassword)
        await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
        await page.getByRole('textbox', { name: 'Email' }).fill(TestingUsers.researcher.identifier)
        await page.getByRole('button', { name: 'Send Verification Code' }).click()
        const dialog = page.getByRole('dialog', { name: 'Account verification' })
        await dialog.getByRole('button', { name: 'Enter verification code' }).click()

        await page.getByRole('textbox', { name: 'Verification code' }).fill(CLERK_MFA_CODE)
        await page.getByLabel('New password', { exact: true }).fill('TestPass1*')
        await page.getByLabel('Confirm New password', { exact: true }).fill('TestPass1*')
        await page.getByRole('button', { name: 'Update password' }).click()

        // A reset does not replace the second factor of an account that has one.
        await expect(page.getByRole('heading', { name: 'Multi-Factor Authentication required' })).toBeVisible()
        await page.getByRole('button', { name: 'SMS Verification' }).click()
        await fillPinInput(page, CLERK_MFA_CODE, 'sms-pin-input')
        await page.getByRole('button', { name: 'Verify code' }).click()

        await page.waitForURL(Routes.dashboard)
        await expect(myStudiesLink(page)).toBeVisible()
    })
})
