import { describe, expect, it } from '@/tests/unit.helpers'
import { vi } from 'vitest'
import { addBreadcrumb } from '@sentry/nextjs'
import { installServerActionResponseProbe } from './server-action-response-probe'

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
                    'x-cache': 'Error from cloudfront',
                    'x-amz-cf-pop': 'IAD89-C1',
                }),
            }),
        )
        // Next still reads the body after the probe does.
        await expect(res.text()).resolves.toContain('502 ERROR')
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
