import { createPublicKey } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { getConfigValue } from '@/server/config'
import type { TunnelKeyRow } from '@/server/db/fusion'
import { RELAY_TOKEN_AUDIENCE, RELAY_TOKEN_ISSUER, type RelayTokenClaims } from './schemas'

// The relay refuses an older token and the tunnel refuses a longer expiry. Raise it there first.
const MAX_RELAY_TOKEN_TTL_S = 900

const TtlSchema = z.coerce.number().int().positive().max(MAX_RELAY_TOKEN_TTL_S).catch(MAX_RELAY_TOKEN_TTL_S)

// bin/prod.run.sh exports secrets through the shell, which turns a PEM's line breaks into spaces.
const restorePemLines = (pem: string) =>
    pem.trim().replace(/-----[A-Z ]+-----|\s+/g, (part) => (part.startsWith('-') ? part : '\n'))

type RelayTokenScope = Pick<RelayTokenClaims, 'relaySessionId' | 'role' | 'studyId' | 'jobId' | 'legId'>

// The fingerprint and proof key come from the directory row, so a token only works for a tunnel
// whose key the organization signed.
export async function mintRelayToken(key: Pick<TunnelKeyRow, 'fingerprint' | 'popKey'>, scope: RelayTokenScope) {
    const privateKeyPem = restorePemLines(await getConfigValue('FUSION_SIGNING_PRIVATE_KEY_PEM'))
    const ttl = TtlSchema.parse((await getConfigValue('FUSION_RELAY_TOKEN_TTL_S', false)) ?? undefined)
    const iat = Math.floor(Date.now() / 1000)
    const claims: RelayTokenClaims = {
        aud: RELAY_TOKEN_AUDIENCE,
        iss: RELAY_TOKEN_ISSUER,
        iat,
        exp: iat + ttl,
        relaySessionId: scope.relaySessionId,
        role: scope.role,
        fingerprint: key.fingerprint,
        popKey: key.popKey,
        studyId: scope.studyId,
        jobId: scope.jobId,
        legId: scope.legId,
    }
    return {
        relayToken: jwt.sign(claims, privateKeyPem, { algorithm: 'RS256' }),
        relayTokenExpiresAt: new Date(claims.exp * 1000).toISOString(),
    }
}

export const relayEndpoint = () => getConfigValue('FUSION_RELAY_WS_URL')

// Null when this environment has no signing key yet.
export async function fusionPublicKeyPem(): Promise<string | null> {
    const privateKeyPem = await getConfigValue('FUSION_SIGNING_PRIVATE_KEY_PEM', false)
    if (!privateKeyPem) return null
    return createPublicKey(restorePemLines(privateKeyPem)).export({ type: 'spki', format: 'pem' }).toString()
}
