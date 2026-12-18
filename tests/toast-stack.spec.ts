import { Routes } from '@/lib/routes/definitions'
import { authFileFor, expect, goto, test, type Page } from './e2e.helpers'
import { seedSavedResearcherProfile, withSharedStateLock } from './e2e.seed'

// OTTER-840. The stack order and gap come from a globals.css rule on a div Mantine adds, and jsdom
// does not lay anything out, so only a browser measuring the toasts catches the rule breaking.
test.describe('toast stack', () => {
    test.use({ storageState: authFileFor('researcher') })

    // The profile spec writes the same fixture researcher, so this takes its turn and saves a
    // complete profile rather than whatever that spec left.
    test('puts the newest toast on top with an 8px gap', async ({ page }) => {
        await withSharedStateLock('researcher-profile', () => stackTwoToasts(page))
    })
})

async function stackTwoToasts(page: Page) {
    await seedSavedResearcherProfile('researcher')
    await goto(page, Routes.researcherProfile)

    await page.getByRole('button', { name: 'Edit profile' }).click()
    const save = page.getByRole('button', { name: 'Save changes' })

    await page.route(`**${Routes.researcherProfile}`, (route) =>
        route.request().method() === 'POST' ? route.abort() : route.fallback(),
    )
    await save.click()
    const older = page.locator('[data-toast-kind="error"]')
    await expect(older).toBeVisible()

    await page.unroute(`**${Routes.researcherProfile}`)
    await save.click()
    const newer = page.locator('[data-toast-kind="success"]')
    await expect(newer).toBeVisible()
    // Hovering pauses the success toast's 4s auto-close, so it outlives the measurement.
    await newer.hover()

    // Retried so a box read mid enter-transition cannot decide the test.
    await expect(async () => {
        const olderBox = await older.boundingBox()
        const newerBox = await newer.boundingBox()
        expect(olderBox!.y - (newerBox!.y + newerBox!.height)).toBeCloseTo(8, 0)
    }).toPass()
}
