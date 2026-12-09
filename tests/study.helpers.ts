import type { APIRequestContext } from '@playwright/test'
import { matchInternalRoute } from '@/lib/routes/match'
import { createEnclaveClient } from './api/enclave-client'
import { expect } from './e2e.helpers'

// The page flows themselves live in tests/flows, which the deployed tier shares; this adds what only
// the hermetic tier can use.
export * from './flows'

// Matches the route on whatever study the page is on, so UI-created studies need no id. The query is
// compared only when the route sets one.
export const onStudyPage =
    (orgSlug: string, route: (params: { orgSlug: string; studyId: string }) => string) => (url: URL) => {
        const match = matchInternalRoute(url.pathname)
        if (match?.kind !== 'study') return false
        const expected = new URL(route({ orgSlug, studyId: match.studyId }), url)
        return url.pathname === expected.pathname && (!expected.search || url.search === expected.search)
    }

// The enclave's upload, played in-process: encrypted with the test key every seeded user holds and
// POSTed to /api/job/:id/results, which records RUN-COMPLETE (a result) or JOB-ERRORED (a log only).
export async function uploadResults(request: APIRequestContext, jobId: string) {
    const response = await createEnclaveClient(request).uploadResults(jobId, {
        resultFile: 'tests/assets/results-with-pii.csv',
    })
    expect(response.status(), await response.text()).toBe(200)
}

export async function uploadErrorLogs(request: APIRequestContext, jobId: string) {
    const response = await createEnclaveClient(request).uploadResults(jobId, { logFile: 'tests/assets/error-log.txt' })
    expect(response.status(), await response.text()).toBe(200)
}
