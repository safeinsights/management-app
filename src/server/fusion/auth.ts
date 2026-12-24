import jwt from 'jsonwebtoken'
import { isEnclaveOrg } from '@/lib/types'
import type { Org } from '@/schema/org'
import { currentDb } from '@/server/request-context'

export const FUSION_API_AUDIENCE = 'safeinsights:bma'

// The message is for the log; the caller is only ever told the token is invalid.
export class FusionTokenError extends Error {}

// Stricter than orgFromAuthToken: requires an audience, an expiry and a recent issue time. That one
// cannot require them without refusing the Setup Apps already deployed.
export async function orgFromFusionAuthToken(
    authorization: string | null,
): Promise<{ org: Org; publicKeyPem: string }> {
    const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1]
    if (!token) throw new FusionTokenError('missing bearer token')

    const slug = jwt.decode(token, { json: true })?.iss
    if (typeof slug !== 'string' || !slug) throw new FusionTokenError('missing org slug')

    const org = await currentDb().selectFrom('org').selectAll('org').where('slug', '=', slug).executeTakeFirst()
    if (!org || !isEnclaveOrg(org)) throw new FusionTokenError(`no enclave org ${slug}`)

    const publicKeyPem = (org.settings as { publicKey?: string } | null)?.publicKey
    if (!publicKeyPem) throw new FusionTokenError(`org ${slug} has no public key`)

    let claims: string | jwt.JwtPayload
    try {
        claims = jwt.verify(token, publicKeyPem, {
            algorithms: ['RS256'],
            audience: FUSION_API_AUDIENCE,
            maxAge: '10m',
        })
    } catch (error) {
        throw new FusionTokenError(`org ${slug}: ${error instanceof Error ? error.message : 'invalid token'}`)
    }
    if (typeof claims === 'string' || claims.exp === undefined) throw new FusionTokenError(`org ${slug}: no expiry`)

    return { org: org as Org, publicKeyPem }
}
