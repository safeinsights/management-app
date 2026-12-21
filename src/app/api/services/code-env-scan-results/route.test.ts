import { expect, test, vi } from 'vitest'
import * as apiHandler from './route'
import { db } from '@/database'
import logger from '@/lib/logger'
import { mockSessionWithTestData, insertTestCodeEnv, BLANK_UUID } from '@/tests/unit.helpers'

const TEST_SECRET = 'test-scan-webhook-secret'

process.env.CODEBUILD_WEBHOOK_SECRET = TEST_SECRET

vi.mock('@/lib/logger', () => ({
    __esModule: true,
    default: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    },
}))

function authedRequest(body: object) {
    return new Request('http://localhost/api/services/code-env-scan-results', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_SECRET}` },
        body: JSON.stringify(body),
    })
}

async function getScanRows(codeEnvId: string) {
    return await db
        .selectFrom('codeScan')
        .select(['status', 'results', 'createdAt'])
        .where('codeEnvId', '=', codeEnvId)
        .orderBy('createdAt', 'desc')
        .execute()
}

test('returns 401 when Authorization header is missing', async () => {
    const req = new Request('http://localhost/api/services/code-env-scan-results', {
        method: 'POST',
        body: JSON.stringify({ codeEnvId: 'any', status: 'SCAN-RUNNING' }),
    })
    const resp = await apiHandler.POST(req)
    expect(resp.status).toBe(401)
    const body = await resp.json()
    expect(body).toEqual({ error: 'unauthorized' })
})

test('returns 401 when token is wrong', async () => {
    const req = new Request('http://localhost/api/services/code-env-scan-results', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-secret' },
        body: JSON.stringify({ codeEnvId: 'any', status: 'SCAN-RUNNING' }),
    })
    const resp = await apiHandler.POST(req)
    expect(resp.status).toBe(401)
    const body = await resp.json()
    expect(body).toEqual({ error: 'unauthorized' })
})

test('returns 400 on invalid payload', async () => {
    const resp = await apiHandler.POST(authedRequest({ codeEnvId: 'some-id', status: 'INVALID' }))
    expect(resp.status).toBe(400)
    const body = await resp.json()
    expect(body.error).toBe('invalid-payload')
})

test('returns 404 for unknown codeEnvId', async () => {
    const resp = await apiHandler.POST(authedRequest({ codeEnvId: BLANK_UUID, status: 'SCAN-RUNNING' }))
    expect(resp.status).toBe(404)
    const body = await resp.json()
    expect(body).toEqual({ error: 'code-env-not-found' })
})

// An admin can delete a code environment while its scan is still queued (MANAGEMENT-APP-1HZX).
test('a scan result for a deleted code env is not reported as an error', async () => {
    vi.mocked(logger.error).mockClear()
    const resp = await apiHandler.POST(authedRequest({ codeEnvId: BLANK_UUID, status: 'SCAN-FAILED' }))
    expect(resp.status).toBe(404)
    expect(logger.error).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining(BLANK_UUID))
})

test('SCAN-RUNNING inserts a new row', async () => {
    const { org } = await mockSessionWithTestData({ isAdmin: true })
    const codeEnv = await insertTestCodeEnv({ orgId: org.id })

    const resp = await apiHandler.POST(authedRequest({ codeEnvId: codeEnv.id, status: 'SCAN-RUNNING' }))
    expect(resp.ok).toBe(true)

    const rows = await getScanRows(codeEnv.id)
    expect(rows.some((r) => r.status === 'SCAN-RUNNING')).toBe(true)
})

test('SCAN-COMPLETE updates the RUNNING row with results', async () => {
    const { org } = await mockSessionWithTestData({ isAdmin: true })
    const codeEnv = await insertTestCodeEnv({ orgId: org.id })

    await apiHandler.POST(authedRequest({ codeEnvId: codeEnv.id, status: 'SCAN-RUNNING' }))

    const plaintextLog = 'CVE-2024-1234: high severity\nCVE-2024-5678: low severity'
    const resp = await apiHandler.POST(authedRequest({ codeEnvId: codeEnv.id, status: 'SCAN-COMPLETE', plaintextLog }))
    expect(resp.ok).toBe(true)

    const rows = await getScanRows(codeEnv.id)
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('SCAN-COMPLETE')
    expect(rows[0].results).toBe(plaintextLog)
})

test('SCAN-FAILED updates the RUNNING row', async () => {
    const { org } = await mockSessionWithTestData({ isAdmin: true })
    const codeEnv = await insertTestCodeEnv({ orgId: org.id })

    await apiHandler.POST(authedRequest({ codeEnvId: codeEnv.id, status: 'SCAN-RUNNING' }))

    const plaintextLog = 'scan failed: timeout'
    const resp = await apiHandler.POST(authedRequest({ codeEnvId: codeEnv.id, status: 'SCAN-FAILED', plaintextLog }))
    expect(resp.ok).toBe(true)

    const rows = await getScanRows(codeEnv.id)
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('SCAN-FAILED')
    expect(rows[0].results).toBe(plaintextLog)
})

test('SCAN-FAILED without prior SCAN-RUNNING inserts a new row', async () => {
    const { org } = await mockSessionWithTestData({ isAdmin: true })
    const codeEnv = await insertTestCodeEnv({ orgId: org.id })

    const plaintextLog = 'Failed to pull image "bad-url": exit code 1'
    const resp = await apiHandler.POST(authedRequest({ codeEnvId: codeEnv.id, status: 'SCAN-FAILED', plaintextLog }))
    expect(resp.ok).toBe(true)

    const rows = await getScanRows(codeEnv.id)
    expect(rows.some((r) => r.status === 'SCAN-FAILED' && r.results === plaintextLog)).toBe(true)
})
