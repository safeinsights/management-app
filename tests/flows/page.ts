import { expect, type Page } from '@playwright/test'

// The nav link's name gains "Updated" while the user has unseen study activity.
export const myStudiesLink = (page: Page) => page.getByRole('link', { name: /^My studies( Updated)?$/ })

export async function goto(page: Page, url: string) {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    // Set by HydrationMarker once the page has hydrated. Segments with their own loading.tsx hydrate
    // in a nested boundary later, so this does not cover them.
    await page.waitForFunction(() => window.isReactHydrated)
}

export async function reload(page: Page) {
    await page.reload()
    await page.waitForFunction(() => window.isReactHydrated)
}

// Safari on macOS tabs only to text fields unless Option is held, so plain Tab skips radios and buttons there.
export async function pressTab(page: Page) {
    const isMacWebKit = page.context().browser()?.browserType().name() === 'webkit' && process.platform === 'darwin'
    await page.keyboard.press(isMacWebKit ? 'Alt+Tab' : 'Tab')
}

// Navigate to a protected URL assuming the session is already restored from
// storageState, then wait for hydration.
export const visitAsRole = async (page: Page, url: string) => {
    await goto(page, url)
}

// The URL changes before the page arrives, and Firefox fails a goto issued while that navigation is
// still in flight, so a flow that ends on My studies waits for the page itself.
export async function arriveAtMyStudies(page: Page) {
    await page.waitForURL('/dashboard')
    await expect(page.getByRole('heading', { name: 'My studies', level: 1 })).toBeVisible()
}
