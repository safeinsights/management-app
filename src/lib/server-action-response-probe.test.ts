import { describe, expect, it, waitFor } from '@/tests/unit.helpers'
import { vi } from 'vitest'
import { addBreadcrumb } from '@sentry/nextjs'
import { BODY_READ_DEADLINE_MS, installServerActionResponseProbe, MAX_BODY_BYTES } from './server-action-response-probe'

vi.mock(import('@sentry/nextjs'), async (importOriginal) => ({
    ...(await importOriginal()),
    addBreadcrumb: vi.fn(),
}))

const ACTION_INIT: RequestInit = { method: 'POST', headers: { 'next-action': '7f3a9c' } }

const probeAnswering = (response: Response) => {
    const target = { fetch: vi.fn().mockResolvedValue(response) as typeof fetch }
    installServerActionResponseProbe(target)
    return target
}

const htmlResponse = (body: BodyInit) => new Response(body, { status: 502, headers: { 'content-type': 'text/html' } })

// A body that sends its first bytes and then never finishes.
const neverEndingBody = (firstChunk: string) =>
    new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new TextEncoder().encode(firstChunk)) })

const bodyBreadcrumb = () =>
    vi.mocked(addBreadcrumb).mock.calls.find(([crumb]) => crumb.category === 'server-action.response.body')?.[0]

describe('installServerActionResponseProbe', () => {
    it('records a server action response that is not RSC, before handing it back', async () => {
        const target = probeAnswering(
            new Response('<html><head><title>502 ERROR</title></head></html>', {
                status: 502,
                headers: {
                    'content-type': 'text/html',
                    'x-cache': 'Error from cloudfront',
                    'x-amz-cf-pop': 'IAD89-C1',
                },
            }),
        )

        const res = await target.fetch('/dashboard', ACTION_INIT)

        expect(addBreadcrumb).toHaveBeenCalledWith(
            expect.objectContaining({
                category: 'server-action.response',
                data: expect.objectContaining({
                    status: 502,
                    contentType: 'text/html',
                    'x-cache': 'Error from cloudfront',
                    'x-amz-cf-pop': 'IAD89-C1',
                }),
            }),
        )
        await waitFor(() =>
            expect(bodyBreadcrumb()?.data).toEqual({
                bytesRead: expect.any(Number),
                truncated: false,
                title: '502 ERROR',
            }),
        )
        // Next still reads the body after the probe does.
        await expect(res.text()).resolves.toContain('502 ERROR')
    })

    it('hands back a response whose body never ends at once, and stops reading it at the deadline', async () => {
        vi.useFakeTimers()
        const target = probeAnswering(htmlResponse(neverEndingBody('<html><title>Gateway Timeout</title>')))

        await target.fetch('/dashboard', ACTION_INIT)

        expect(bodyBreadcrumb()).toBeUndefined()
        await vi.advanceTimersByTimeAsync(BODY_READ_DEADLINE_MS)
        expect(bodyBreadcrumb()?.data).toEqual(expect.objectContaining({ truncated: true, title: 'Gateway Timeout' }))
        vi.useRealTimers()
    })

    it('reads no more than the byte limit of a large body', async () => {
        const target = probeAnswering(htmlResponse(`<html><title>Big</title>${'x'.repeat(MAX_BODY_BYTES * 4)}</html>`))

        await target.fetch('/dashboard', ACTION_INIT)

        await waitFor(() =>
            expect(bodyBreadcrumb()?.data).toEqual({ bytesRead: MAX_BODY_BYTES, truncated: true, title: 'Big' }),
        )
    })

    it.each([
        ['an RSC response', new Response('0:{}', { headers: { 'content-type': 'text/x-component' } })],
        ['an action redirect', new Response(null, { headers: { 'x-action-redirect': '/account/signin;replace' } })],
    ])('leaves %s alone', async (_name, response) => {
        await probeAnswering(response).fetch('/dashboard', ACTION_INIT)

        expect(addBreadcrumb).not.toHaveBeenCalled()
    })

    it('leaves a request that is not a server action alone', async () => {
        await probeAnswering(new Response('<html></html>', { headers: { 'content-type': 'text/html' } })).fetch('/x')

        expect(addBreadcrumb).not.toHaveBeenCalled()
    })
})
