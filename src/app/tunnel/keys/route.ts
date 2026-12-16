import logger from '@/lib/logger'
import { legRunForParty, publishTunnelKey } from '@/server/db/fusion'
import { parseBody, tunnelJson, TunnelRefusedError, wrapTunnelRoute } from '@/server/fusion/api'
import { tunnelKeyFingerprint, verifyKeyBlobSignature } from '@/server/fusion/key-blob'
import { PublishKeyRequestSchema } from '@/server/fusion/schemas'
import { currentDb } from '@/server/request-context'

// A Setup App publishes its tunnel's public keys, signed with the organization's key.
export const PUT = wrapTunnelRoute('/tunnel/keys', async ({ req, org, publicKeyPem }) => {
    const body = await parseBody(req, PublishKeyRequestSchema)
    const run = await legRunForParty(currentDb(), { studyId: body.studyId, legId: body.legId, orgId: org.id })
    if (!run || run.jobId !== body.jobId) throw new TunnelRefusedError(403, 'not a party of a live run of this leg')

    const keys = { publicKey: Buffer.from(body.publicKey, 'base64url'), popKey: Buffer.from(body.popKey, 'base64url') }
    // Checked against the ids as they are stored, because those are what the peer is given to verify.
    const signed = {
        studyId: run.studyId,
        jobId: run.jobId,
        legId: run.legId,
        connectionId: body.connectionId.toLowerCase(),
        ...keys,
    }
    if (!verifyKeyBlobSignature(publicKeyPem, signed, Buffer.from(body.keySignature, 'base64url'))) {
        throw new TunnelRefusedError(400, 'key signature does not verify')
    }
    if (tunnelKeyFingerprint(keys) !== body.fingerprint) {
        throw new TunnelRefusedError(400, 'fingerprint does not match the keys')
    }

    const generation = await publishTunnelKey(currentDb(), run, body)
    if (generation === null) throw new TunnelRefusedError(403, 'not a party of a live run of this leg')
    logger.info('fusion.key_published', { legId: run.legId, org: org.slug, generation })
    return tunnelJson({ generation }, 201)
})
