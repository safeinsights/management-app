import logger from '@/lib/logger'
import { latestKeyRow, legRunForParty } from '@/server/db/fusion'
import { parseQuery, tunnelEmpty, tunnelJson, TunnelRefusedError, wrapTunnelRoute } from '@/server/fusion/api'
import { LegQuerySchema, type PeerKeyResponse } from '@/server/fusion/schemas'
import { currentDb } from '@/server/request-context'

// The other side's newest key. Its tunnel verifies the signature itself, so nothing here vouches for it.
export const GET = wrapTunnelRoute('/tunnel/peer-key', async ({ req, org }) => {
    const query = parseQuery(req, LegQuerySchema)
    const run = await legRunForParty(currentDb(), { ...query, orgId: org.id })
    if (!run) throw new TunnelRefusedError(403, 'not a party of a live run of this leg')

    const key = await latestKeyRow(currentDb(), { legRunId: run.id, orgId: run.peerOrgId })
    if (!key) return tunnelEmpty()
    const response: PeerKeyResponse = { ...key, studyId: run.studyId, legId: run.legId, orgSlug: run.peerOrgSlug }
    logger.info('fusion.peer_key_served', { legId: run.legId, org: org.slug, generation: key.generation })
    return tunnelJson(response)
})
