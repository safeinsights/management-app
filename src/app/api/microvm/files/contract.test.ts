import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StudyState } from '@/lib/study-screen'
import { canResearcherChangeCodeFiles } from '@/lib/study-screen'
import { applyMicrovmFileSync, studyPayload, verifySyncToken } from '@/server/microvm/workspaces'
import launchConfig from '@/server/microvm/contract/launch-config.json'
import pullResponse from '@/server/microvm/contract/pull-response.json'
import pushRequest from '@/server/microvm/contract/push-request.json'
import * as route from './route'

// src/server/microvm/contract holds copies of the examples in iac
// management-app/microvm/runner/idehooks/testdata/contract, which si-hooks (the IDE MicroVM) is tested
// against. Keep the two copies identical: a change to the wire format changes both.

vi.mock('@/server/microvm/workspaces', () => ({
    verifySyncToken: vi.fn(),
    applyMicrovmFileSync: vi.fn(),
    studyPayload: vi.fn(),
}))
vi.mock('@/server/study-code-gate', () => ({
    studyCodeStateFor: vi.fn(async () => ({}) as StudyState),
    lockStudyRow: vi.fn(),
}))
vi.mock('@/lib/study-screen', () => ({ canResearcherChangeCodeFiles: vi.fn() }))
vi.mock('@/server/request-context', () => ({
    currentDb: () => ({}),
    withTransaction: async (_db: unknown, fn: (trx: unknown) => unknown) => fn({}),
}))

const { studyId } = pushRequest

beforeEach(() => {
    vi.mocked(verifySyncToken).mockResolvedValue(true)
    vi.mocked(canResearcherChangeCodeFiles).mockReturnValue(true)
    vi.mocked(applyMicrovmFileSync).mockResolvedValue({ applied: true })
})

describe('the push si-hooks sends', () => {
    // scannedAt, on the MicroVM's clock, only marks the request that ends a scan; pulledAt, on the
    // app's clock, is the heartbeat time.
    it('is accepted, with its files, its deletions and its list time reaching the sync', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(pushRequest.pulledAt + 1_000)
        const res = await route.POST(
            new Request('http://localhost/api/microvm/files', {
                method: 'POST',
                headers: { Authorization: `Bearer ${launchConfig.sync.token}` },
                body: JSON.stringify(pushRequest),
            }),
        )
        vi.restoreAllMocks()

        expect(res.status).toBe(204)
        expect(applyMicrovmFileSync).toHaveBeenCalledWith(
            {
                studyId,
                files: pushRequest.files,
                deleted: pushRequest.deleted,
                expected: pushRequest.expected,
                scannedAfter: pushRequest.pulledAt,
            },
            launchConfig.sync.token,
        )
    })

    // si-hooks keeps its edits on a 412, pulls the app's change on its next tick, and merges.
    it('is refused with 412 when the app changed a file since si-hooks last synced it', async () => {
        vi.mocked(applyMicrovmFileSync).mockResolvedValue({ applied: false, reason: 'stale', paths: ['Main.R'] })
        const res = await route.POST(
            new Request('http://localhost/api/microvm/files', {
                method: 'POST',
                headers: { Authorization: `Bearer ${launchConfig.sync.token}` },
                body: JSON.stringify(pushRequest),
            }),
        )

        expect(res.status).toBe(412)
        expect(await res.json()).toEqual({ stale: ['Main.R'] })
    })
})

describe('the list si-hooks fetches', () => {
    it('has the fields of the example', async () => {
        vi.mocked(studyPayload).mockResolvedValue({ files: pullResponse.files })
        const res = await route.GET(
            new Request(`http://localhost/api/microvm/files?studyId=${studyId}`, {
                headers: { Authorization: `Bearer ${launchConfig.sync.token}` },
            }),
        )

        expect(Object.keys(await res.json()).sort()).toEqual(Object.keys(pullResponse).sort())
    })
})
