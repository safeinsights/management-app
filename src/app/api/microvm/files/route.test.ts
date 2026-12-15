import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { DBExecutor } from '@/database'
import { canResearcherChangeCodeFiles, type StudyState } from '@/lib/study-screen'
import { applyMicrovmFileSync, studyPayload, verifySyncToken } from '@/server/microvm/workspaces'
import { lockStudyRow, studyCodeStateFor } from '@/server/study-code-gate'
import * as route from './route'

vi.mock('@/server/microvm/workspaces', () => ({
    verifySyncToken: vi.fn(),
    applyMicrovmFileSync: vi.fn(),
    studyPayload: vi.fn(),
}))
vi.mock('@/server/study-code-gate', () => ({ studyCodeStateFor: vi.fn(), lockStudyRow: vi.fn() }))
vi.mock('@/lib/study-screen', () => ({ canResearcherChangeCodeFiles: vi.fn() }))
vi.mock('@/lib/logger', () => ({
    __esModule: true,
    default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const studyId = '01a11e77-c475-76d9-a1c2-765bf7fd232d'
const sync = {
    studyId,
    files: [{ path: 'main.R', content: 'cHJpbnQoMSk=', mtime: 1 }],
    deleted: [],
    scannedAt: 1_800_000_000_000,
}
const headers = (token?: string): HeadersInit => (token ? { Authorization: `Bearer ${token}` } : {})
const post = (token?: string, body: object = sync) =>
    route.POST(
        new Request('http://localhost/api/microvm/files', {
            method: 'POST',
            headers: headers(token),
            body: JSON.stringify(body),
        }),
    )
const get = (token?: string, id = studyId) =>
    route.GET(new Request(`http://localhost/api/microvm/files?studyId=${id}`, { headers: headers(token) }))

beforeEach(() => {
    vi.mocked(verifySyncToken).mockImplementation(async (id, token) => id === studyId && token === 'the-sync-token')
    vi.mocked(studyCodeStateFor).mockResolvedValue({} as StudyState)
    vi.mocked(canResearcherChangeCodeFiles).mockReturnValue(true)
    vi.mocked(applyMicrovmFileSync).mockResolvedValue({ applied: true })
})

describe('POST', () => {
    test('applies a sync from the study MicroVM while the round is open', async () => {
        expect((await post('the-sync-token')).status).toBe(204)
        expect(applyMicrovmFileSync).toHaveBeenCalledWith(sync, 'the-sync-token')
    })

    test('accepts an empty push, the heartbeat the MicroVM sends on every scan', async () => {
        const heartbeat = { studyId, files: [], deleted: [], scannedAt: 1_800_000_000_000 }
        expect((await post('the-sync-token', heartbeat)).status).toBe(204)
        expect(applyMicrovmFileSync).toHaveBeenCalledWith(heartbeat, 'the-sync-token')
    })

    test('refuses an unknown token before it reads the study', async () => {
        expect((await post('someone-else')).status).toBe(401)
        expect((await post()).status).toBe(401)
        expect(lockStudyRow).not.toHaveBeenCalled()
        expect(applyMicrovmFileSync).not.toHaveBeenCalled()
    })

    // A relaunch between the first check and the lock replaces the token.
    test('refuses the sync when the token no longer matches under the lock', async () => {
        vi.mocked(applyMicrovmFileSync).mockResolvedValue({ applied: false, reason: 'unauthorized' })
        expect((await post('the-sync-token')).status).toBe(401)
    })

    test('writes nothing once the round is submitted', async () => {
        vi.mocked(canResearcherChangeCodeFiles).mockReturnValue(false)

        expect((await post('the-sync-token')).status).toBe(409)
        expect(applyMicrovmFileSync).not.toHaveBeenCalled()
    })

    // Submit holds the same lock while it copies the files, so a push that arrives then waits for it.
    test('checks the round and writes the files while it holds the study row lock', async () => {
        await post('the-sync-token')

        const [[lockDb, lockedId]] = vi.mocked(lockStudyRow).mock.calls
        expect(lockedId).toBe(studyId)
        expect((lockDb as DBExecutor).isTransaction).toBe(true)
        expect(vi.mocked(studyCodeStateFor).mock.calls[0][0]).toBe(lockDb)
        const lockedAt = vi.mocked(lockStudyRow).mock.invocationCallOrder[0]
        expect(vi.mocked(studyCodeStateFor).mock.invocationCallOrder[0]).toBeGreaterThan(lockedAt)
        expect(vi.mocked(applyMicrovmFileSync).mock.invocationCallOrder[0]).toBeGreaterThan(lockedAt)
    })

    test('answers 413 with the reason when the files are over a size limit', async () => {
        vi.mocked(applyMicrovmFileSync).mockResolvedValue({ applied: false, reason: 'too-large', error: 'too big' })

        const response = await post('the-sync-token')

        expect(response.status).toBe(413)
        expect(await response.json()).toEqual({ error: 'too big' })
    })
})

describe('GET', () => {
    test('lists the study files with a download url for each', async () => {
        const files = [{ path: 'main.R', mtime: 1_800_000_000, size: 8, url: 'https://s3/main.R' }]
        vi.mocked(studyPayload).mockResolvedValue({ files })

        const response = await get('the-sync-token')

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ files })
        expect(studyPayload).toHaveBeenCalledWith(studyId)
    })

    test('refuses a caller without the study token', async () => {
        expect((await get('someone-else')).status).toBe(401)
        expect((await get()).status).toBe(401)
        expect(studyPayload).not.toHaveBeenCalled()
    })

    test('refuses a request without a study id', async () => {
        expect((await get('the-sync-token', 'not-a-uuid')).status).toBe(400)
    })
})
