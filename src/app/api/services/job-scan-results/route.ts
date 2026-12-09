import { z } from 'zod'
import { recordJobScan } from '@/server/job-scan'
import { createWebhookHandler } from '../webhook-handler'

const ROUTE = '/api/services/job-scan-results'

const schema = z.object({
    jobId: z.string(),
    status: z.enum(['CODE-SUBMITTED', 'CODE-SCANNED', 'JOB-ERRORED']),
    plaintextLog: z.string().optional(),
    // OTTER-779. Optional on purpose: a build started before this shipped carries no round, and
    // refusing every one of those would drop a scan of the code on screen. Coerced because the
    // round crosses a repository boundary, as a value the scanner merges into its own payload.
    round: z.coerce.number().int().positive().optional(),
})

// A stale or already recorded delivery is answered 200 all the same: the build did its work, and a
// retry would only deliver the same result again.
export const POST = createWebhookHandler({
    route: ROUTE,
    schema,
    entityNotFoundMessage: 'job-not-found',
    // A delivery that names no round is read as the first one, which is the only round a build
    // predating OTTER-779 can still be current for. That keeps the round check closed against a
    // caller that omits the round, rather than leaving it permanently disabled for one.
    handler: (body) => recordJobScan({ ...body, round: body.round ?? 1 }, ROUTE),
})
