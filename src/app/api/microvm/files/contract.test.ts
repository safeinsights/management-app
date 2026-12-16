import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StudyState } from '@/lib/study-screen'
import { canResearcherChangeCodeFiles } from '@/lib/study-screen'
import { applyMicrovmFileSync, verifySyncToken } from '@/server/microvm/workspaces'
import launchConfig from '@/server/microvm/contract/launch-config.json'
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
    // scannedAt marks the request that ends a scan; sentAt and the times themselves, on the
    // MicroVM's clock, are not used.
    it('is accepted, with its files, its deletions and the end of its scan reaching the sync', async () => {
        const res = await route.POST(
            new Request('http://localhost/api/microvm/files', {
                method: 'POST',
                headers: { Authorization: `Bearer ${launchConfig.sync.token}` },
                body: JSON.stringify(pushRequest),
            }),
        )

        expect(res.status).toBe(204)
        expect(applyMicrovmFileSync).toHaveBeenCalledWith(
            {
                studyId,
                files: pushRequest.files,
                deleted: pushRequest.deleted,
                endsScan: true,
            },
            launchConfig.sync.token,
        )
    })
})
