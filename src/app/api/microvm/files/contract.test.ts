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
    it('is accepted, with every field reaching the sync', async () => {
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
                scannedAt: expect.any(Number),
            },
            launchConfig.sync.token,
        )
    })

    // sentAt is the VM's clock at send time: the scan time moves by the VM clock's offset from the app's.
    it('moves scannedAt onto the app clock', async () => {
        const now = pushRequest.sentAt + 60_000
        vi.spyOn(Date, 'now').mockReturnValue(now)
        await route.POST(
            new Request('http://localhost/api/microvm/files', {
                method: 'POST',
                headers: { Authorization: 'Bearer t' },
                body: JSON.stringify(pushRequest),
            }),
        )
        vi.restoreAllMocks()

        const [sync] = vi.mocked(applyMicrovmFileSync).mock.calls.at(-1)!
        expect(sync.scannedAt).toBe(pushRequest.scannedAt + (now - pushRequest.sentAt))
    })
})
