import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GET } from './route'

const actions = vi.hoisted(() => ({
    ensure: vi.fn(),
    status: vi.fn(),
}))
vi.mock('@/server/actions/workspaces.actions', () => ({
    ensureWorkspaceAction: actions.ensure,
    getWorkspaceLaunchStatusAction: actions.status,
}))

const LAMBDA_TIMEOUT_MS = 30_000
const params = Promise.resolve({ studyId: 'study-1' })

beforeEach(() => {
    vi.useFakeTimers({ now: 0 })
})
afterEach(() => {
    vi.useRealTimers()
})

// The browser sets Sec-Fetch-Site; a Request built here drops it as a forbidden header.
const launchRequest = (site = 'same-origin') => ({ headers: new Headers({ 'sec-fetch-site': site }) }) as Request

const elapsed = (ms: number) => vi.setSystemTime(Date.now() + ms)

// A MicroVM stuck in PENDING: each status call uses all the time it is offered, as the real wait does.
it('gives up with the failure page before the Lambda timeout, counting the launch', async () => {
    actions.ensure.mockImplementation(async () => {
        elapsed(8_000)
        return { success: true }
    })
    const waits: number[] = []
    actions.status.mockImplementation(async ({ waitMs }: { waitMs: number }) => {
        waits.push(waitMs)
        elapsed(waitMs)
        return { url: null, failed: false, reason: 'MicroVM is starting' }
    })

    const response = GET(launchRequest(), { params })
    await vi.runAllTimersAsync()
    const page = await response

    expect(page.status).toBe(503)
    expect(await page.text()).toContain('The IDE is still starting.')
    expect(Date.now()).toBeLessThan(LAMBDA_TIMEOUT_MS)
    expect(waits[0]).toBeLessThanOrEqual(15_000)
})

it('redirects to the IDE once it is ready', async () => {
    actions.ensure.mockResolvedValue({ success: true })
    actions.status.mockResolvedValue({ url: 'https://ide/_auth/study-1/?t=x', failed: false, reason: 'RUNNING' })

    const page = await GET(launchRequest(), { params })

    expect(page.headers.get('location')).toBe('https://ide/_auth/study-1/?t=x')
})

it.each(['cross-site', 'same-site', ''])('refuses a %j navigation without launching', async (site) => {
    const page = await GET(launchRequest(site), { params })

    expect(page.status).toBe(403)
    expect(actions.ensure).not.toHaveBeenCalled()
})

it('launches from a typed or bookmarked url', async () => {
    actions.ensure.mockResolvedValue({ success: true })
    actions.status.mockResolvedValue({ url: 'https://ide/_auth/study-1/?t=x', failed: false, reason: 'RUNNING' })

    const page = await GET(launchRequest('none'), { params })

    expect(page.headers.get('location')).toBe('https://ide/_auth/study-1/?t=x')
})
