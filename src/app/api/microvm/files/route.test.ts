import { beforeEach, expect, test, vi } from 'vitest'
import { canResearcherChangeCodeFiles, type StudyState } from '@/lib/study-screen'
import { applyMicrovmFileSync, verifySyncToken } from '@/server/microvm/workspaces'
import { studyCodeStateFor } from '@/server/study-code-gate'
import * as route from './route'

vi.mock('@/server/microvm/workspaces', () => ({ verifySyncToken: vi.fn(), applyMicrovmFileSync: vi.fn() }))
vi.mock('@/server/study-code-gate', () => ({ studyCodeStateFor: vi.fn() }))
vi.mock('@/lib/study-screen', () => ({ canResearcherChangeCodeFiles: vi.fn() }))
vi.mock('@/lib/logger', () => ({
    __esModule: true,
    default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const studyId = '01a11e77-c475-76d9-a1c2-765bf7fd232d'
const sync = { studyId, files: [{ path: 'main.R', content: 'cHJpbnQoMSk=', mtime: 1 }], deleted: [] }
const post = (token?: string) =>
    route.POST(
        new Request('http://localhost/api/microvm/files', {
            method: 'POST',
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            body: JSON.stringify(sync),
        }),
    )

beforeEach(() => {
    vi.mocked(verifySyncToken).mockImplementation(async (id, token) => id === studyId && token === 'the-sync-token')
    vi.mocked(studyCodeStateFor).mockResolvedValue({} as StudyState)
    vi.mocked(applyMicrovmFileSync).mockResolvedValue(true)
})

test('applies a sync from the study MicroVM while the round is open', async () => {
    vi.mocked(canResearcherChangeCodeFiles).mockReturnValue(true)

    expect((await post('the-sync-token')).status).toBe(204)
    expect(applyMicrovmFileSync).toHaveBeenCalledWith(sync, 'the-sync-token')
})

test('refuses an unknown token before it reads the study', async () => {
    expect((await post('someone-else')).status).toBe(401)
    expect(studyCodeStateFor).not.toHaveBeenCalled()
    expect(applyMicrovmFileSync).not.toHaveBeenCalled()
})

test('writes nothing once the round is submitted', async () => {
    vi.mocked(canResearcherChangeCodeFiles).mockReturnValue(false)

    expect((await post('the-sync-token')).status).toBe(409)
    expect(applyMicrovmFileSync).not.toHaveBeenCalled()
})
