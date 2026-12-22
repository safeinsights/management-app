import { stubFusionConfig } from '@/tests/fusion.helpers'
import { afterEach, describe, expect, it, vi } from '@/tests/unit.helpers'
import { GET } from './route'

describe('GET /api/fusion/public-key', () => {
    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it('returns only the public half of the signing key', async () => {
        const publicPem = stubFusionConfig()
        const res = await GET()
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ pem: publicPem })
    })

    it('reads a key whose line breaks the start script turned into spaces', async () => {
        const publicPem = stubFusionConfig()
        vi.stubEnv(
            'FUSION_SIGNING_PRIVATE_KEY_PEM',
            process.env.FUSION_SIGNING_PRIVATE_KEY_PEM!.trim().replace(/\n/g, ' '),
        )
        const res = await GET()
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ pem: publicPem })
    })

    it('answers 503 where no signing key is configured', async () => {
        vi.stubEnv('FUSION_SIGNING_PRIVATE_KEY_PEM', undefined)
        vi.stubEnv('SECRETS_ARN', undefined)
        expect((await GET()).status).toBe(503)
    })
})
