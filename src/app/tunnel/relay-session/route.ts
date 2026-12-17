import logger from '@/lib/logger'
import { latestKeyRow, legRunForParty } from '@/server/db/fusion'
import { parseQuery, tunnelJson, TunnelRefusedError, wrapTunnelRoute } from '@/server/fusion/api'
import { settleFusionRuns } from '@/server/fusion/runs'
import { RelaySessionQuerySchema, type RelaySessionResponse } from '@/server/fusion/schemas'
import { mintRelayToken, relayEndpoint } from '@/server/fusion/signing'
import { currentDb } from '@/server/request-context'

// Called when a tunnel is set up and again each time its relay token nears expiry. Only the token
// changes between calls.
export const GET = wrapTunnelRoute('/tunnel/relay-session', async ({ req, org }) => {
    const query = parseQuery(req, RelaySessionQuerySchema)
    await settleFusionRuns(currentDb(), query.legId)
    const run = await legRunForParty(currentDb(), { studyId: query.studyId, legId: query.legId, orgId: org.id })
    if (!run || run.jobId !== query.jobId || run.role !== query.role) {
        throw new TunnelRefusedError(403, 'not a party of a live run of this leg')
    }

    const key = await latestKeyRow(currentDb(), { legRunId: run.id, orgId: org.id })
    if (!key) throw new TunnelRefusedError(409, 'publish the tunnel key before requesting a relay session')

    const response: RelaySessionResponse = {
        relayEndpoint: await relayEndpoint(),
        relaySessionId: run.relaySessionId,
        ...(await mintRelayToken(key, run)),
        role: run.role,
        direction: run.direction,
        peerOrgSlug: run.peerOrgSlug,
        sessionNonce: run.sessionNonce,
    }
    logger.info('fusion.relay_session_issued', { legId: run.legId, org: org.slug, generation: key.generation })
    return tunnelJson(response)
})
