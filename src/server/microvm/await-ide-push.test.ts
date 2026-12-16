import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'
import { GetObjectCommand, type GetObjectCommandOutput, NoSuchKey, S3Client } from '@aws-sdk/client-s3'
import { GetMicrovmCommand, LambdaMicrovmsClient } from '@aws-sdk/client-lambda-microvms'
import logger from '@/lib/logger'
import { awaitIdePush, IDE_PUSH_WAIT_MS, waitForIdePush } from './await-ide-push'

vi.mock('@/server/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/server/config')>()),
    DEPLOYED_ENV: true,
}))
vi.mock('@/lib/logger', () => ({
    __esModule: true,
    default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const ssm = mockClient(SSMClient)
const s3 = mockClient(S3Client)
const microvms = mockClient(LambdaMicrovmsClient)
const studyId = '01a11e77-c475-76d9-a1c2-765bf7fd232d'
const heartbeatKey = `studies/${studyId}/sync-heartbeat.json`
const submittedAt = 1_800_000_000_000

const jsonBody = (value: object) =>
    ({ transformToString: async () => JSON.stringify(value) }) as unknown as GetObjectCommandOutput['Body']
const heartbeatAt = (scannedAfter: number) =>
    s3.on(GetObjectCommand, { Key: heartbeatKey }).resolves({ Body: jsonBody({ scannedAfter }) })

beforeEach(() => {
    vi.useFakeTimers({ now: submittedAt })
    vi.stubEnv('MICROVM_CONFIG_PARAMETER', '/safeinsights/microvm-ide-test')
    for (const client of [ssm, s3, microvms]) client.reset()
    ssm.on(GetParameterCommand).resolves({ Parameter: { Value: JSON.stringify({ workspacesBucket: 'workspaces' }) } })
    s3.on(GetObjectCommand).rejects(new NoSuchKey({ message: 'none', $metadata: {} }))
    s3.on(GetObjectCommand, { Key: `studies/${studyId}/microvm.json` }).resolves({
        Body: jsonBody({ microvmId: 'microvm-abc', syncTokenHash: createHash('sha256').update('t').digest('hex') }),
    })
    microvms.on(GetMicrovmCommand).resolves({ state: 'RUNNING' })
})

afterEach(() => {
    vi.useRealTimers()
})

// Settles the promise without awaiting it, so the test can tell a pending wait from a finished one.
const track = (promise: Promise<boolean>) => {
    const result: { done: boolean; value?: boolean } = { done: false }
    promise.then((value) => Object.assign(result, { done: true, value }))
    return result
}

it('returns at once when the IDE is suspended, as it pushed before it suspended', async () => {
    microvms.on(GetMicrovmCommand).resolves({ state: 'SUSPENDED' })

    expect(await awaitIdePush(studyId, submittedAt)).toBe(true)
    expect(s3.commandCalls(GetObjectCommand, { Key: heartbeatKey })).toHaveLength(0)
})

it('waits until the IDE pushes a scan taken after Submit was clicked', async () => {
    heartbeatAt(submittedAt - 1)
    const wait = track(awaitIdePush(studyId, submittedAt))

    await vi.advanceTimersByTimeAsync(1_000)
    expect(wait.done).toBe(false)

    heartbeatAt(submittedAt + 500)
    await vi.advanceTimersByTimeAsync(250)
    expect(wait).toEqual({ done: true, value: true })
})

it('goes on with a warning when no new push lands in time', async () => {
    heartbeatAt(submittedAt)
    const wait = track(awaitIdePush(studyId, submittedAt))

    await vi.advanceTimersByTimeAsync(IDE_PUSH_WAIT_MS - 250)
    expect(wait.done).toBe(false)

    await vi.advanceTimersByTimeAsync(500)
    expect(wait).toEqual({ done: true, value: false })
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('no IDE push'))
})

it('goes on with a warning when it cannot tell whether the IDE is running', async () => {
    microvms.on(GetMicrovmCommand).rejects(new Error('throttled'))

    expect(await awaitIdePush(studyId, submittedAt)).toBe(false)
    expect(logger.warn).toHaveBeenCalled()
})

it('tells Submit when the IDE may hold edits the submission lacks', async () => {
    heartbeatAt(submittedAt)
    const flag = waitForIdePush(() => studyId)({})

    await vi.advanceTimersByTimeAsync(IDE_PUSH_WAIT_MS + 250)
    expect(await flag).toEqual({ ideChangesMayBeMissing: true })
})

it('tells Submit nothing is missing once the IDE pushed after the click', async () => {
    heartbeatAt(submittedAt + 1)

    expect(await waitForIdePush(() => studyId)({})).toEqual({ ideChangesMayBeMissing: false })
})
