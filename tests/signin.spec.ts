import { Routes } from '@/lib/routes/definitions'
import { CLERK_MFA_CODE, e2eSignOut, expect, fillPinInput, test, TestingUsers } from './e2e.helpers'

test.describe('user sign in', async () => {
    for (const [role, props] of Object.entries(TestingUsers)) {
        test(`login as ${role}`, async ({ page, browserName }) => {
            // The legal user lands on the terms until legal-acknowledgement.spec has run, and that runs on Chromium only.
            test.skip(
                role === 'legal' && browserName !== 'chromium',
                'The legal user is acknowledged on Chromium only.',
            )

            await page.goto(Routes.accountSignin)
            await e2eSignOut(page)

            const fillForm = async () => {
                await page.getByLabel('email').fill(props.identifier)
                await page.getByRole('textbox', { name: 'Password' }).fill(props.password)
                await page.getByRole('button', { name: 'login' }).click()
            }

            await fillForm()

            await page
                .getByRole('heading', { name: /multi-factor authentication required/i })
                .waitFor({ state: 'visible' })
            await page.getByRole('button', { name: 'SMS Verification' }).click()

            await page.getByRole('heading', { name: /verify your code/i }).waitFor({ state: 'visible' })
            await fillPinInput(page, CLERK_MFA_CODE, 'sms-pin-input')
            const verifyBtn = page.getByRole('button', { name: /verify code/i })
            await expect(verifyBtn).toBeEnabled()
            await verifyBtn.click()

            // Every seeded role holds a key; a keyless one would be sent to key setup instead.
            await page.getByRole('heading', { name: 'My studies' }).waitFor({ state: 'visible' })
        })
    }
})
