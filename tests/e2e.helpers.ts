import { E2E_ROLE_COOKIE } from '@/lib/clerk-fake/cookie'
import { ROLE_FIXTURES } from '@/lib/clerk-fake/fixtures'
import { AUTH_CHANGED_EVENT } from '@/lib/clerk-fake/store'
import { faker } from '@faker-js/faker'
import {
    type Browser,
    type BrowserContext,
    type BrowserType,
    type Page,
    expect,
    test as baseTest,
} from '@playwright/test'
import fs from 'fs'
import { addCoverageReport } from 'monocart-reporter'
import path from 'path'
import { fileURLToPath } from 'url'
import { E2E_TARGET } from './common.helpers'

export * from './common.helpers'
// goto and the Lexical helpers live in tests/flows so the deployed tier can share them. The study
// flows need the seeded org slugs, so specs take those from tests/study.helpers.
export * from './flows/page'
export * from './flows/lexical'
export { fs, path }

// since we're extending test from here, we might as well export some other often-used items
export { expect, type Page } from '@playwright/test'

export type CollectV8CodeCoverageOptions = {
    browserType: BrowserType
    page: Page
    use: () => Promise<void>
    enableJsCoverage: boolean
    enableCssCoverage: boolean
}

function browserSupportsV8CodeCoverage(browserType: BrowserType): boolean {
    return browserType.name() === 'chromium'
}

// See https://playwright.dev/docs/api/class-coverage.
// This instruments code using v8 and then attaches the code coverage data
// to the monocart-reporter.
export async function collectV8CodeCoverageAsync(options: CollectV8CodeCoverageOptions): Promise<void> {
    const v8CodeCoverageSupported = browserSupportsV8CodeCoverage(options.browserType)
    const codeCoverageEnabled = options.enableJsCoverage || options.enableCssCoverage
    if (!v8CodeCoverageSupported || !codeCoverageEnabled) {
        await options.use()
        return
    }
    const page = options.page
    const startCoveragePromises: Promise<void>[] = []
    if (options.enableJsCoverage) {
        const startJsCoveragePromise = page.coverage.startJSCoverage({
            resetOnNavigation: false,
        })
        startCoveragePromises.push(startJsCoveragePromise)
    }
    if (options.enableCssCoverage) {
        const startCssCoveragePromise = page.coverage.startCSSCoverage({
            resetOnNavigation: false,
        })
        startCoveragePromises.push(startCssCoveragePromise)
    }
    await Promise.all(startCoveragePromises)
    await options.use()

    const stopCoveragePromises: Promise<unknown>[] = []
    if (options.enableJsCoverage) {
        const stopJsCoveragePromise = page.coverage.stopJSCoverage()
        stopCoveragePromises.push(stopJsCoveragePromise)
    }
    if (options.enableCssCoverage) {
        const stopCssCoveragePromise = page.coverage.stopCSSCoverage()
        stopCoveragePromises.push(stopCssCoveragePromise)
    }
    const coverageReports = await Promise.all(stopCoveragePromises)
    const coverageData = coverageReports.flat()
    if (coverageData.length > 0) {
        await addCoverageReport(coverageData, test.info())
    }
}

// OTTER-690 caps the study title at 60 characters and Step 1 enforces it, so a generated title
// has to fit or the flow cannot get past the first page. The generated words are only there to
// make a failure readable; the suffix and timestamp are what make the title unique, so the words
// are what gets trimmed.
const STUDY_TITLE_MAX_CHARACTERS = 60

class StudyFeatures {
    public studyTitle = `${faker.hacker.ingverb()} ${faker.commerce.productName().toLowerCase()}`

    uniqueTitle(suffix: string) {
        const unique = `${suffix} ${Date.now()}`
        const roomForWords = STUDY_TITLE_MAX_CHARACTERS - unique.length - ' - '.length
        const words = this.studyTitle.slice(0, Math.max(roomForWords, 0)).trim()
        // A long suffix can leave no room at all, and a bare separator would then lead the title.
        return words ? `${words} - ${unique}` : unique
    }

    static perWorkerFeatures: Record<number, StudyFeatures> = {}

    static getFeature(workerIndex: number) {
        return (
            StudyFeatures.perWorkerFeatures[workerIndex] ||
            (StudyFeatures.perWorkerFeatures[workerIndex] = new StudyFeatures())
        )
    }
}

// See https://playwright.dev/docs/test-fixtures and https://playwright.dev/docs/test-parameterize
// Note that we pass page scoped as first and worker fixture types as a second template parameter.
export const test = baseTest.extend<{ codeCoverageAutoTestFixture: void }, { studyFeatures: StudyFeatures }>({
    codeCoverageAutoTestFixture: [
        async ({ browser, page }, use): Promise<void> => {
            const options: CollectV8CodeCoverageOptions = {
                browserType: browser.browserType(),
                page: page,
                use: use,
                // V8 coverage start/stop runs on every test. It's only needed for the
                // coverage report (the test:coverage step / CI), so allow opting out
                // (E2E_COVERAGE=0) to speed up local iteration runs.
                enableJsCoverage: process.env.E2E_COVERAGE !== '0',
                enableCssCoverage: false,
            }
            await collectV8CodeCoverageAsync(options)
        },
        { auto: true },
    ],
    studyFeatures: [
        // must use object, see https://playwright.dev/docs/test-fixtures and https://playwright.dev/docs/test-parameterize
        // eslint-disable-next-line no-empty-pattern
        async ({}, use, workerInfo) => {
            const feat = StudyFeatures.getFeature(workerInfo.workerIndex)
            await use(feat)
        },
        { scope: 'worker' },
    ],
})

// Auth is faked in-app (src/lib/clerk-fake) — there is no Clerk server, and a session is just
// the __e2e_role cookie. Clearing it only changes what the server sees, so notifyClient
// dispatches the store's sync event; leave it off to simulate a stale client session.
export const e2eSignOut = async (page: Page, { notifyClient = false } = {}) => {
    await page
        .context()
        .clearCookies({ name: E2E_ROLE_COOKIE })
        .catch(() => {})
    if (notifyClient) {
        await page.evaluate((event) => window.dispatchEvent(new Event(event)), AUTH_CHANGED_EVENT)
    }
}

// The fake's session is only the role cookie, so restoring it is what signing in again does.
// The origin, not page.url(): Playwright scopes the cookie to the URL's directory, and a signed-out tab
// may already be on /account/signin, where the cookie would never reach /dashboard.
export const e2eRestoreSession = async (page: Page, role: TestingRole) => {
    await page.context().addCookies([{ name: E2E_ROLE_COOKIE, value: role, url: new URL(page.url()).origin }])
}

type ClerkSignInParams = {
    password: string
    identifier: string
    mfa: string
}

export const CLERK_MFA_CODE = '424242'

export const readTestSupportFile = (file: string) => {
    const filename = fileURLToPath(import.meta.url) // get the resolved path to the file

    return fs.promises.readFile(path.join(path.dirname(filename), 'support', file), 'utf8')
}

export type TestingRole = 'researcher' | 'reviewer' | 'admin' | 'legal'

// Credentials for driving the faked sign-in form. Identifiers come from the same
// fixtures the in-app fake matches on (src/lib/clerk-fake/fixtures); the password is any
// non-empty value (the fake accepts it for a known email). No real secrets needed.
const FAKE_PASSWORD = 'e2e-fake-password'
export const TestingUsers: Record<TestingRole, ClerkSignInParams> = {
    admin: { mfa: CLERK_MFA_CODE, identifier: ROLE_FIXTURES.admin.email, password: FAKE_PASSWORD },
    researcher: { mfa: CLERK_MFA_CODE, identifier: ROLE_FIXTURES.researcher.email, password: FAKE_PASSWORD },
    reviewer: { mfa: CLERK_MFA_CODE, identifier: ROLE_FIXTURES.reviewer.email, password: FAKE_PASSWORD },
    legal: { mfa: CLERK_MFA_CODE, identifier: ROLE_FIXTURES.legal.email, password: FAKE_PASSWORD },
}

// Per-role storageState file written by tests/global.setup.ts and consumed by specs
// via `test.use({ storageState: authFileFor('reviewer') })`. Partitioned by target, so a
// deployed-tier run (real Clerk sessions) never reuses or clobbers the local fake ones.
export const authFileFor = (role: TestingRole) =>
    path.join(path.dirname(fileURLToPath(import.meta.url)), '.auth', E2E_TARGET, `${role}.json`)

// Opens a context that restores `role`'s saved session from storageState (no
// sign-in) and returns the context + page. The storageState file must exist (written
// by globalSetup). Caller closes the context. This is the fast
// multi-role primitive: a single seeded test acts as researcher and reviewer by
// opening one of these per role instead of re-signing-in.
export const openContextWithSavedRole = async (
    browser: Browser,
    role: TestingRole,
): Promise<{ context: BrowserContext; page: Page }> => {
    const context = await browser.newContext({ storageState: authFileFor(role) })
    const page = await context.newPage()
    return { context, page }
}

// Runs `fn` against a page authenticated as `role` (session restored from
// storageState), then tears the context down. Keeps role-switching explicit and
// cheap inside a seeded test: `await withRole(browser, 'reviewer', async (page) =>
// { ... })`.
export const withRole = async (
    browser: Browser,
    role: TestingRole,
    fn: (page: Page) => Promise<void>,
): Promise<void> => {
    const { context, page } = await openContextWithSavedRole(browser, role)
    try {
        await fn(page)
    } finally {
        await context.close()
    }
}

// The legal pages against their hi-fi (Figma WGMNNhD9OFDmFEMOAZoIEr, frame 351:11432). Callers use
// LEGAL_DESIGN_VIEWPORT, that frame's size. Re-read inside toPass: the layout settles over several
// frames after hydration, and one evaluate per attempt keeps every check on the same layout.
export const LEGAL_DESIGN_VIEWPORT = { width: 1440, height: 900 }

export async function expectLegalLayoutToMatchDesign(page: Page) {
    const card = page.getByRole('tabpanel').locator('.mantine-Paper-root').first()
    await expect(card).toBeVisible()

    await expect(async () => {
        const layout = await card.evaluate((cardEl) => {
            const tablist = document.querySelector('[role="tablist"]')!
            const tabs = tablist.getBoundingClientRect()
            // The tab list spans the content column. Main's content box is symmetric within the
            // design's available space beside the nav, so equal margins there mean centred.
            const main = cardEl.closest('main')!
            const style = getComputedStyle(main)
            const area = main.getBoundingClientRect()
            const cardStyle = getComputedStyle(cardEl)
            return {
                gap: cardEl.getBoundingClientRect().top - tabs.bottom,
                width: tabs.width,
                left: tabs.left - (area.left + parseFloat(style.paddingLeft)),
                right: area.right - parseFloat(style.paddingRight) - tabs.right,
                tabRows: new Set(
                    [...tablist.querySelectorAll('[role="tab"]')].map((t) => t.getBoundingClientRect().top),
                ).size,
                // The design insets the card's header and table 40px on every side.
                cardPadding: [
                    cardStyle.paddingTop,
                    cardStyle.paddingRight,
                    cardStyle.paddingBottom,
                    cardStyle.paddingLeft,
                ],
            }
        })
        expect(Math.round(layout.gap)).toBe(32)
        expect(Math.round(layout.width)).toBe(1036)
        expect(Math.abs(layout.left - layout.right)).toBeLessThanOrEqual(2)
        expect(layout.tabRows).toBe(1)
        expect(layout.cardPadding).toEqual(['40px', '40px', '40px', '40px'])
    }).toPass()
}
