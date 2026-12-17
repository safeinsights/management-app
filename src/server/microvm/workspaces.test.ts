import { createHash, createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'
import {
    DeleteObjectCommand,
    GetObjectCommand,
    type GetObjectCommandOutput,
    HeadObjectCommand,
    ListObjectsV2Command,
    NoSuchKey,
    PutObjectCommand,
    S3Client,
} from '@aws-sdk/client-s3'
import { GetMicrovmCommand, LambdaMicrovmsClient } from '@aws-sdk/client-lambda-microvms'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import {
    MAX_STUDY_FILE_COUNT,
    MAX_STUDY_FILE_COUNT_TEXT,
    MAX_STUDY_FILES_BYTES,
    MAX_STUDY_FILES_TEXT,
    MAX_UPLOAD_FILE_BYTES,
} from '@/lib/types'
import {
    applyMicrovmFileSync,
    currentIdeMicrovmId,
    getMicrovmLaunchStatus,
    hasUnpushedMicrovmEdits,
    readSyncHeartbeat,
} from './workspaces'

vi.mock(import('@/server/config'), async (importOriginal) => ({
    ...(await importOriginal()),
    DEPLOYED_ENV: true,
}))

const ssm = mockClient(SSMClient)
const s3 = mockClient(S3Client)
const microvms = mockClient(LambdaMicrovmsClient)
const secrets = mockClient(SecretsManagerClient)

const config = {
    imageArn: 'arn:aws:lambda:us-east-1:123456789012:microvm-image:research-ide-test',
    runnerLogGroup: '/aws/lambda-microvms/runner-test',
    layerHash: 'layer-1',
    layerSourceUri: 's3://assets/layer.zip',
    imageNamePrefix: 'ide-test-',
    baseRepositoryName: 'si/microvm-base-test',
    executionRoleArn: 'arn:aws:iam::123456789012:role/exec',
    egressConnectorArn: 'arn:aws:lambda:us-east-1:123456789012:network-connector:abc',
    sampleDataSecrets: [],
    workspacesBucket: 'workspaces',
    logGroup: '/aws/lambda-microvms/crate-ide-sandbox',
    ideDomain: 'code.example.org',
    launchTokenSecret: 'MicrovmLaunchTokenKey',
}
const launchKey = 'the-launch-key'
const user = { id: 'user-1', name: 'Ada Lovelace' }
const studyId = '01a11e77-c475-76d9-a1c2-765bf7fd232d'
const microvmId = 'microvm-abc'
const syncToken = 'the-microvm-token'
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

const recordBody = (record: object) =>
    ({ transformToString: async () => JSON.stringify(record) }) as unknown as GetObjectCommandOutput['Body']

// The study's stored files, by name and size.
const storeFiles = (files: Record<string, number>) => {
    s3.on(ListObjectsV2Command).resolves({
        Contents: Object.entries(files).map(([name, Size]) => ({ Key: `studies/${studyId}/files/${name}`, Size })),
    })
}

beforeEach(() => {
    vi.stubEnv('MICROVM_CONFIG_PARAMETER', '/safeinsights/microvm-ide-test')
    ssm.reset()
    s3.reset()
    microvms.reset()
    secrets.reset()
    secrets.on(GetSecretValueCommand, { SecretId: config.launchTokenSecret }).resolves({ SecretString: launchKey })
    ssm.on(GetParameterCommand).resolves({ Parameter: { Value: JSON.stringify(config) } })
    s3.on(GetObjectCommand).rejects(new NoSuchKey({ message: 'none', $metadata: {} }))
    s3.on(GetObjectCommand, { Key: `studies/${studyId}/microvm.json` }).resolves({
        Body: recordBody({ microvmId, syncTokenHash: sha256(syncToken) }),
    })
    s3.on(HeadObjectCommand).resolves({ Metadata: {} })
    storeFiles({})
})

describe('applyMicrovmFileSync', () => {
    const sync = {
        studyId,
        files: [{ path: 'main.R', content: Buffer.from('print(1)\n').toString('base64'), mtime: 1_800_000_000 }],
        deleted: ['old.R'],
    }
    const filePuts = () =>
        s3.commandCalls(PutObjectCommand).filter((call) => call.args[0].input.Key!.includes('/files/'))
    const heartbeatPuts = () =>
        s3
            .commandCalls(PutObjectCommand)
            .filter((call) => call.args[0].input.Key === `studies/${studyId}/sync-heartbeat.json`)
    const base64OfSize = (bytes: number) => Buffer.alloc(bytes).toString('base64')

    it('refuses a token other than the one the MicroVM was launched with', async () => {
        expect(await applyMicrovmFileSync(sync, 'someone-else')).toEqual({ applied: false, reason: 'unauthorized' })
        expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0)
        expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(0)
    })

    it('writes changed files with their mtime and removes deleted ones', async () => {
        expect(await applyMicrovmFileSync(sync, syncToken)).toEqual({ applied: true })

        const [put] = filePuts()
        expect(put.args[0].input).toMatchObject({
            Bucket: 'workspaces',
            Key: `studies/${studyId}/files/main.R`,
            Metadata: { mtime: '1800000000' },
        })
        expect(s3.commandCalls(DeleteObjectCommand)[0].args[0].input.Key).toBe(`studies/${studyId}/files/old.R`)
    })

    it('ignores names that reach outside the study directory', async () => {
        await applyMicrovmFileSync(
            { ...sync, files: [{ ...sync.files[0], path: '../x/main.R' }], deleted: ['a/b'] },
            syncToken,
        )
        expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0)
        expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(0)
    })

    it('writes nothing when one file is over the per-file limit', async () => {
        const big = { path: 'big.csv', content: base64OfSize(MAX_UPLOAD_FILE_BYTES + 1), mtime: 1 }

        const result = await applyMicrovmFileSync({ ...sync, files: [...sync.files, big] }, syncToken)

        expect(result).toMatchObject({ applied: false, reason: 'too-large' })
        expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0)
        expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(0)
    })

    describe('against the study total', () => {
        // 1000 bytes free.
        beforeEach(() => {
            storeFiles({ 'data.csv': MAX_STUDY_FILES_BYTES - 1600, 'old.R': 600 })
        })

        it('writes nothing when the batch would take the study over the limit', async () => {
            const grow = { path: 'more.R', content: base64OfSize(1001), mtime: 1 }

            const result = await applyMicrovmFileSync(
                { studyId, files: [grow], deleted: [], scannedAfter: 5 },
                syncToken,
            )

            expect(result).toEqual({ applied: false, reason: 'too-large', error: MAX_STUDY_FILES_TEXT })
            expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0)
        })

        it('counts a replaced file and a deleted one only once', async () => {
            // 1000 free + 600 from old.R going, so 1600 new bytes fit exactly.
            const grow = { path: 'more.R', content: base64OfSize(1600), mtime: 1 }

            const result = await applyMicrovmFileSync({ ...sync, files: [grow] }, syncToken)

            expect(result).toEqual({ applied: true })
            expect(filePuts()).toHaveLength(1)
        })

        // Starter code can put a study over the limit; its IDE must still sync and shrink it.
        it('accepts a push that does not grow a study already over the limit', async () => {
            storeFiles({ 'starter.csv': MAX_STUDY_FILES_BYTES + 5000, 'old.R': 600 })
            const shrink = { path: 'old.R', content: base64OfSize(100), mtime: 1 }

            const result = await applyMicrovmFileSync(
                { studyId, files: [shrink], deleted: [], scannedAfter: 5 },
                syncToken,
            )

            expect(result).toEqual({ applied: true })
            expect(heartbeatPuts()).toHaveLength(1)
        })
    })

    // An upload in the app while the IDE scans must not be overwritten or deleted by that scan's push.
    describe("against the app's changes since the IDE last synced", () => {
        beforeEach(() => {
            storeFiles({ 'main.R': 10, 'old.R': 10 })
            for (const [name, mtime] of [
                ['main.R', '1000.5'],
                ['old.R', '900'],
            ]) {
                s3.on(HeadObjectCommand, { Key: `studies/${studyId}/files/${name}` }).resolves({ Metadata: { mtime } })
            }
        })

        it('applies a push whose expected times match what the app holds', async () => {
            const result = await applyMicrovmFileSync(
                { ...sync, expected: { 'main.R': 1000, 'old.R': 900 } },
                syncToken,
            )

            expect(result).toEqual({ applied: true })
            expect(filePuts()).toHaveLength(1)
        })

        it('writes and deletes nothing when the app changed a file since', async () => {
            const result = await applyMicrovmFileSync({ ...sync, expected: { 'main.R': 999, 'old.R': 900 } }, syncToken)

            expect(result).toEqual({ applied: false, reason: 'stale', paths: ['main.R'] })
            expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0)
            expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(0)
        })

        it('refuses a new file when the app has one by that name that the IDE has not seen', async () => {
            const result = await applyMicrovmFileSync(
                { ...sync, expected: { 'main.R': null, 'old.R': 900 } },
                syncToken,
            )

            expect(result).toEqual({ applied: false, reason: 'stale', paths: ['main.R'] })
        })

        it('applies a push from an si-hooks that sends no expected times', async () => {
            expect(await applyMicrovmFileSync(sync, syncToken)).toEqual({ applied: true })
        })
    })

    describe('against the file count', () => {
        const tenFiles = Object.fromEntries(
            Array.from({ length: MAX_STUDY_FILE_COUNT }, (_, i) => [i === 0 ? 'old.R' : `f${i}.R`, 10]),
        )
        const newFile = { path: 'more.R', content: base64OfSize(10), mtime: 1 }

        it('writes nothing when the batch would add an eleventh file', async () => {
            storeFiles(tenFiles)

            const result = await applyMicrovmFileSync({ studyId, files: [newFile], deleted: [] }, syncToken)

            expect(result).toEqual({ applied: false, reason: 'too-large', error: MAX_STUDY_FILE_COUNT_TEXT })
            expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0)
        })

        it('accepts a new file when the batch deletes another, and does not count the files the app writes', async () => {
            storeFiles({ ...tenFiles, 'CLAUDE.md': 10, '.claude-context-hash': 64 })

            const result = await applyMicrovmFileSync({ ...sync, files: [newFile] }, syncToken)

            expect(result).toEqual({ applied: true })
        })
    })

    describe('heartbeat', () => {
        const heartbeatAt = (scannedAfter: number) =>
            s3.on(GetObjectCommand, { Key: `studies/${studyId}/sync-heartbeat.json` }).resolves({
                Body: recordBody({ scannedAfter }),
            })

        it('moves to the list time that the push of a whole scan carries', async () => {
            await applyMicrovmFileSync({ studyId, files: [], deleted: [], scannedAfter: 1_800_000_000_123 }, syncToken)

            expect(JSON.parse(heartbeatPuts()[0].args[0].input.Body as string)).toEqual({
                scannedAfter: 1_800_000_000_123,
            })
        })

        it('stays put on a request that does not end a scan', async () => {
            await applyMicrovmFileSync(sync, syncToken)

            expect(filePuts()).toHaveLength(1)
            expect(heartbeatPuts()).toHaveLength(0)
        })

        // A push the IDE gave up on can land after the next sync listed the files again. It keeps the
        // list time of its own scan, so it cannot pass for the newer scan that Submit waits for.
        it('never moves back, so a late push leaves the newer heartbeat in place', async () => {
            heartbeatAt(2_000)

            await applyMicrovmFileSync({ ...sync, scannedAfter: 1_000 }, syncToken)

            expect(heartbeatPuts()).toHaveLength(0)
            expect(await readSyncHeartbeat(studyId)).toBe(2_000)
        })

        // A push the app acknowledges is one the IDE counts as synced, so skipping its files loses them.
        it('applies every push, whatever the heartbeat says', async () => {
            heartbeatAt(2_000)

            expect(await applyMicrovmFileSync({ ...sync, scannedAfter: 1_000 }, syncToken)).toEqual({ applied: true })

            expect(filePuts()).toHaveLength(1)
            expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(1)
        })
    })
})

describe('hasUnpushedMicrovmEdits', () => {
    it.each([
        ['RUNNING', true],
        ['PENDING', true],
        ['SUSPENDED', false],
        ['TERMINATED', false],
    ] as const)('is %s → %s', async (state, expected) => {
        microvms.on(GetMicrovmCommand).resolves({ state })
        expect(await hasUnpushedMicrovmEdits(studyId)).toBe(expected)
    })

    it('is false for a study whose IDE was never launched', async () => {
        s3.on(GetObjectCommand, { Key: `studies/${studyId}/microvm.json` }).rejects(
            new NoSuchKey({ message: 'none', $metadata: {} }),
        )
        expect(await hasUnpushedMicrovmEdits(studyId)).toBe(false)
    })
})

describe('currentIdeMicrovmId', () => {
    it('is the id of the launched IDE MicroVM', async () => {
        expect(await currentIdeMicrovmId(studyId)).toBe(microvmId)
    })

    it('is null while a launch holds the claim', async () => {
        s3.on(GetObjectCommand, { Key: `studies/${studyId}/microvm.json` }).resolves({
            Body: recordBody({ claimedAt: Date.now() }),
        })
        expect(await currentIdeMicrovmId(studyId)).toBeNull()
    })

    it('is null for a study whose IDE was never launched', async () => {
        s3.on(GetObjectCommand, { Key: `studies/${studyId}/microvm.json` }).rejects(
            new NoSuchKey({ message: 'none', $metadata: {} }),
        )
        expect(await currentIdeMicrovmId(studyId)).toBeNull()
    })
})

describe('getMicrovmLaunchStatus', () => {
    it('hands back an IDE url carrying a launch token for the study once the MicroVM runs', async () => {
        microvms.on(GetMicrovmCommand).resolves({ state: 'RUNNING' })

        const status = await getMicrovmLaunchStatus(studyId, user)

        expect(status.failed).toBe(false)
        const url = new URL(status.url!)
        // Each study's IDE has its own origin, so a page in one study cannot read another study's IDE.
        expect(`${url.origin}${url.pathname}`).toBe(`https://${studyId}.${config.ideDomain}/_auth/`)
        const [payload, signature] = url.searchParams.get('t')!.split('.')
        expect(signature).toBe(createHmac('sha256', launchKey).update(payload).digest('base64url'))
        const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
        expect(claims).toMatchObject({ study: studyId, user: user.id, name: user.name })
        expect(claims.exp).toBeGreaterThan(Date.now() / 1000)
    })

    it('treats a suspended MicroVM as ready, since it resumes on the first request', async () => {
        microvms.on(GetMicrovmCommand).resolves({ state: 'SUSPENDED' })
        expect((await getMicrovmLaunchStatus(studyId, user)).url).not.toBeNull()
    })

    it('fails when the MicroVM has terminated', async () => {
        microvms.on(GetMicrovmCommand).resolves({ state: 'TERMINATED', stateReason: 'max duration' })

        const status = await getMicrovmLaunchStatus(studyId, user)

        expect(status.failed).toBe(true)
        expect(status.url).toBeNull()
    })
})
