import { useState } from 'react'
import { vi } from 'vitest'
import {
    describe,
    expect,
    it,
    beforeEach,
    mockClerkSession,
    render,
    screen,
    staleActionError,
    userEvent,
    waitFor,
    faker,
    type Mock,
} from '@/tests/unit.helpers'
import { captureException } from '@sentry/nextjs'
import { notifications } from '@mantine/notifications'
import { STALE_DEPLOYMENT_NOTIFICATION_ID } from '@/components/errors'
import { STALE_DEPLOYMENT_TITLE } from '@/lib/errors'
import { getQueryClient, Providers } from '@/components/layout/providers'

vi.mock('@sentry/nextjs', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sentry/nextjs')>()),
    captureException: vi.fn(() => 'event-id'),
}))

const showMock = notifications.show as unknown as Mock
const captureMock = vi.mocked(captureException)

const failWith = async (error: Error, meta?: { errorMessage?: string; reportsOwnErrors?: boolean }) => {
    const queryKey = [faker.string.uuid()]
    await getQueryClient()
        .fetchQuery({ queryKey, queryFn: () => Promise.reject(error), retry: false, meta })
        .catch(() => undefined)
    return queryKey
}

// Queries carry no error handling of their own, so the cache handler is the only thing standing
// between a failed background poll and silence (OTTER-726).
describe('the shared query client', () => {
    beforeEach(() => {
        showMock.mockClear()
        captureMock.mockClear()
    })

    it('offers a reload when a query meets an action id this build no longer holds', async () => {
        await failWith(staleActionError())

        await waitFor(() =>
            expect(showMock).toHaveBeenCalledWith(
                expect.objectContaining({ id: STALE_DEPLOYMENT_NOTIFICATION_ID, title: STALE_DEPLOYMENT_TITLE }),
            ),
        )
    })

    it('tells the reader about any other failure the query opted in to reporting', async () => {
        await failWith(new TypeError('Failed to fetch'), { errorMessage: 'Failed to load file activity' })

        await waitFor(() =>
            expect(showMock).toHaveBeenCalledWith(
                expect.objectContaining({ 'data-toast-kind': 'error', title: 'Failed to load file activity' }),
            ),
        )
    })

    it('stays quiet for a query that named no message, rather than toasting every poll', async () => {
        await failWith(new TypeError('Failed to fetch'))

        expect(showMock).not.toHaveBeenCalled()
    })

    // The poll is the only client-side measure of how often a build stops holding an action id, so
    // this path has to reach Sentry and not only the screen.
    it('captures a stale action id met by a background query', async () => {
        await failWith(staleActionError())

        await waitFor(() => expect(captureMock).toHaveBeenCalled())
    })

    // The IDE launcher captures a failed status poll itself; reporting it here too sent two events.
    it('leaves a query that reports its own failures alone, even for a stale action id', async () => {
        await failWith(staleActionError(), { reportsOwnErrors: true })

        expect(captureMock).not.toHaveBeenCalled()
        expect(showMock).not.toHaveBeenCalled()
    })
})

const rejectUnhandled = (reason: unknown) =>
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }))

// Clerk's invalidateCacheAction runs before every setActive with no catch, so a tab left open across
// a deploy hung on the MFA form with nothing on screen (MANAGEMENT-APP-455).
describe('an unhandled rejection', () => {
    beforeEach(() => {
        showMock.mockClear()
        mockClerkSession(null)
    })

    it('offers a reload when it carries an action id this build no longer holds', async () => {
        render(<Providers singleUserEditing>page</Providers>)

        rejectUnhandled(staleActionError())

        await waitFor(() =>
            expect(showMock).toHaveBeenCalledWith(
                expect.objectContaining({ id: STALE_DEPLOYMENT_NOTIFICATION_ID, title: STALE_DEPLOYMENT_TITLE }),
            ),
        )
    })

    it('leaves any other rejection to the global handler', () => {
        render(<Providers singleUserEditing>page</Providers>)

        rejectUnhandled(new TypeError('Failed to fetch'))

        expect(showMock).not.toHaveBeenCalled()
    })
})

function BreakablePage() {
    const [broken, setBroken] = useState(false)
    if (broken) throw new Error('render failed')
    return <button onClick={() => setBroken(true)}>Break the page</button>
}

// The boundary swaps out everything inside it, so an announcer mounted there would go with the page
// and leave the error screen's new title unspoken (OTTER-823).
describe('the error boundary', () => {
    it('leaves the route announcer in place to announce the error screen', async () => {
        mockClerkSession(null)
        render(
            <Providers singleUserEditing>
                <BreakablePage />
            </Providers>,
        )

        await userEvent.click(screen.getByRole('button', { name: 'Break the page' }))

        await waitFor(() =>
            expect(screen.getByTestId('route-announcer')).toHaveTextContent('Something went wrong - SafeInsights'),
        )
    })
})
