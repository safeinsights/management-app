import { expect, type Page } from '@playwright/test'
import { Routes } from '@/lib/routes/definitions'
import { matchInternalRoute } from '@/lib/routes/match'

// The two orgs of a study. Each tier passes its own: seeded slugs in the hermetic tier, the
// environment's in the deployed tier.
export type StudyOrgs = { labSlug: string; enclaveSlug: string }

export const researcherDashboard = ({ labSlug }: StudyOrgs) => Routes.orgDashboard({ orgSlug: labSlug })
export const reviewerDashboard = ({ enclaveSlug }: StudyOrgs) => Routes.orgDashboard({ orgSlug: enclaveSlug })

// Matches the route on whatever study the page is on, so UI-created studies need no id. The query is
// compared only when the route sets one.
export const onStudyPage =
    (orgSlug: string, route: (params: { orgSlug: string; studyId: string }) => string) => (url: URL) => {
        const match = matchInternalRoute(url.pathname)
        if (match?.kind !== 'study') return false
        const expected = new URL(route({ orgSlug, studyId: match.studyId }), url)
        return url.pathname === expected.pathname && (!expected.search || url.search === expected.search)
    }

export const onAnyStudyPage = (url: URL) => matchInternalRoute(url.pathname)?.kind === 'study'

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
    await page.waitForURL(Routes.dashboard)
    await expect(page.getByRole('heading', { name: 'My studies', level: 1 })).toBeVisible()
}
