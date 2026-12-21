import { describe, expect, it } from '@/tests/unit.helpers'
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
                    title: '502 ERROR',
                    truncated: false,
                    'x-cache': 'Error from cloudfront',
                    'x-amz-cf-pop': 'IAD89-C1',
                }),
            }),
        )
        // Next still reads the body after the probe does.
        await expect(res.text()).resolves.toContain('502 ERROR')
    })

    it('hands back a response whose body never ends at the deadline, with what it read', async () => {
        vi.useFakeTimers()
        const target = probeAnswering(htmlResponse(neverEndingBody('<html><title>Gateway Timeout</title>')))
        let isHandedBack = false

        const pending = target.fetch('/dashboard', ACTION_INIT).then(() => (isHandedBack = true))
        await vi.advanceTimersByTimeAsync(BODY_READ_DEADLINE_MS - 1)
        expect(isHandedBack).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        await pending

        expect(addBreadcrumb).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ truncated: true, title: 'Gateway Timeout' }),
            }),
        )
        vi.useRealTimers()
    })

    it('reads no more than the byte limit of a large body', async () => {
        const target = probeAnswering(htmlResponse(`<html><title>Big</title>${'x'.repeat(MAX_BODY_BYTES * 4)}</html>`))

        await target.fetch('/dashboard', ACTION_INIT)

        expect(addBreadcrumb).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ bytesRead: MAX_BODY_BYTES, truncated: true, title: 'Big' }),
            }),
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
