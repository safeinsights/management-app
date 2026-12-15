import { Routes } from '@/lib/routes/definitions'
import { authFileFor, expect, goto, myStudiesLink, test } from './e2e.helpers'
import { ENCLAVE_SLUG } from './e2e.seed'

// The pages around the app: the root, the build information, the public privacy notice, the health
// check and the not-found view.

test.use({ storageState: authFileFor('reviewer') })

test('The root page sends a signed-in user to their studies', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.waitForURL(Routes.dashboard)
    await expect(myStudiesLink(page)).toBeVisible()
})

test('The about page reports the build', async ({ page }) => {
    await goto(page, Routes.about)
    await expect(page.getByText('Release:', { exact: true })).toBeVisible()
    // A local build carries no release tag, editor release or infrastructure version.
    await expect(page.getByText('not deployed').first()).toBeVisible()
    await expect(page.getByText('Clerk Key:')).toBeVisible()
})

test('An unknown page under an org shows the not-found view', async ({ page }) => {
    await page.goto(`/${ENCLAVE_SLUG}/does-not-exist`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Page Not Found', level: 1 })).toBeVisible()
    await expect(page.getByText('Take me back')).toBeVisible()
})

test('The privacy notice is a public page', async ({ browser }) => {
    const context = await browser.newContext({ storageState: undefined })
    try {
        const page = await context.newPage()
        await goto(page, Routes.privacyNotice)
        await expect(page.getByText('Version 1. Seeded for end-to-end tests.')).toBeVisible()
    } finally {
        await context.close()
    }
})

test('The health check reports a working stack', async ({ request }) => {
    const response = await request.get('/api/health')
    expect(response.status(), await response.text()).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'ok' })
})
