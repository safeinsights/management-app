import { fusionPublicKeyPem } from '@/server/fusion/signing'

export const dynamic = 'force-dynamic'

// Public on purpose: a relay deployment reads the key it verifies relay tokens with.
export async function GET() {
    const pem = await fusionPublicKeyPem()
    if (!pem) return Response.json({ error: 'not-configured' }, { status: 503 })
    return Response.json({ pem })
}
