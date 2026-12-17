import logger from '@/lib/logger'
import { legRunForConnection } from '@/server/db/fusion'
import { parseBody, tunnelEmpty, TunnelRefusedError, wrapTunnelRoute } from '@/server/fusion/api'
import { recordStatusReport, settleFusionRuns } from '@/server/fusion/runs'
import { StatusReportSchema } from '@/server/fusion/schemas'
import { currentDb } from '@/server/request-context'

// A Setup App forwards what its own tunnel reported. Reports are still taken once a run has settled:
// the side that finishes second has a last report to deliver and retries until it is accepted.
export const POST = wrapTunnelRoute('/tunnel/status', async ({ req, org }) => {
    const report = await parseBody(req, StatusReportSchema)
    const run = await legRunForConnection(currentDb(), {
        studyId: report.studyId,
        legId: report.legId,
        connectionId: report.connectionId,
        orgId: org.id,
    })
    if (!run || report.orgSlug !== org.slug || report.jobId !== run.jobId || report.role !== run.role) {
        throw new TunnelRefusedError(403, 'report does not match the caller')
    }

    await settleFusionRuns(currentDb(), run.legId)
    await recordStatusReport(currentDb(), run, report)
    logger.info('fusion.status_received', {
        legId: run.legId,
        org: org.slug,
        state: report.state,
        reason: report.reason,
    })
    return tunnelEmpty()
})
