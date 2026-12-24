import { consumedByLeg, legRunForParty } from '@/server/db/fusion'
import { parseQuery, tunnelEmpty, tunnelJson, TunnelRefusedError, wrapTunnelRoute } from '@/server/fusion/api'
import { LegQuerySchema } from '@/server/fusion/schemas'
import { currentDb } from '@/server/request-context'

// What the leg has already spent, so a restarted tunnel keeps counting toward the same caps.
export const GET = wrapTunnelRoute('/tunnel/consumed', async ({ req, org }) => {
    const query = parseQuery(req, LegQuerySchema)
    const run = await legRunForParty(currentDb(), { ...query, orgId: org.id })
    if (!run) throw new TunnelRefusedError(403, 'not a party of a live run of this leg')

    const consumed = await consumedByLeg(currentDb(), run.legId)
    return consumed ? tunnelJson(consumed) : tunnelEmpty()
})
