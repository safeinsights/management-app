import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import {
    DeleteObjectCommand,
    GetObjectCommand,
    NoSuchKey,
    PutObjectCommand,
    S3Client,
    S3ServiceException,
    type GetObjectCommandOutput,
} from '@aws-sdk/client-s3'
import {
    CreateMicrovmAuthTokenCommand,
    GetMicrovmCommand,
    LambdaMicrovmsClient,
    RunMicrovmCommand,
    TerminateMicrovmCommand,
} from '@aws-sdk/client-lambda-microvms'
import { db } from '@/database'
import logger from '@/lib/logger'
import { insertTestCodeEnv, insertTestStudyOnly } from '@/tests/unit.helpers'
import { ensureRunner } from './runner'

const config = {
    executionRoleArn: 'arn:aws:iam::123456789012:role/exec',
    egressConnectorArn: 'arn:aws:lambda:us-east-1:123456789012:network-connector:abc',
    workspacesBucket: 'workspaces',
    runnerLogGroup: '/aws/lambda-microvms/runner-test',
}
// The study's IDE VM, as its workspace record names it; null while there is none or it is claimed.
let ideMicrovmId: string | null = 'ide-1'
const unrecordedTerminated: string[] = []
// Plain functions: the suite resets vi.fn() implementations between tests.
vi.mock('./config', () => ({ getMicrovmConfig: async () => config }))
vi.mock('./workspaces', () => ({
    studyEnvironment: async () => ({ DATA_PATH: 's3://bucket/sample' }),
    currentIdeMicrovmId: async () => ideMicrovmId,
    terminateUnrecorded: async (_logCtx: string, microvmId: string) => {
        unrecordedTerminated.push(microvmId)
    },
}))
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: async () => 'https://s3/launch-config' }))

const s3 = mockClient(S3Client)
const microvms = mockClient(LambdaMicrovmsClient)
const imageArn = 'arn:aws:lambda:us-east-1:123456789012:microvm-image:runner-test-0123456789abcdef'
const body = (value: object) =>
    ({ transformToString: async () => JSON.stringify(value) }) as unknown as GetObjectCommandOutput['Body']

// A study on an R code environment whose image is built, at version 2.0.
const studyWithImage = async (image: { imageVersion: string | null; status?: 'IMAGE-READY' | 'IMAGE-RUNNING' }) => {
    const { org, study } = await insertTestStudyOnly()
    const codeEnv = await insertTestCodeEnv({ orgId: org.id, language: 'R', url: `example.com/r:${randomUUID()}` })
    await db
        .insertInto('microvmImage')
        .values({
            url: codeEnv.url,
            status: image.status ?? 'IMAGE-READY',
            imageArn: image.imageVersion ? imageArn : null,
            imageVersion: image.imageVersion,
        })
        .execute()
    return study
}

beforeEach(() => {
    ideMicrovmId = 'ide-1'
    unrecordedTerminated.length = 0
    s3.reset()
    microvms.reset()
    s3.on(GetObjectCommand).rejects(new NoSuchKey({ message: 'none', $metadata: {} }))
    s3.on(PutObjectCommand).resolves({})
    microvms.on(RunMicrovmCommand).resolves({ microvmId: 'runner-new' })
    microvms.on(GetMicrovmCommand).resolves({ state: 'RUNNING', endpoint: 'abc.lambda-microvm.example' })
    microvms.on(CreateMicrovmAuthTokenCommand).resolves({ authToken: { 'X-aws-proxy-auth': 'the-runner-token' } })
    microvms.on(TerminateMicrovmCommand).resolves({})
})

describe('ensureRunner', () => {
    it('says why there is no runner when the image is not built', async () => {
        const study = await studyWithImage({ imageVersion: null, status: 'IMAGE-RUNNING' })

        const answer = await ensureRunner(study.id, db)

        expect(answer).toEqual({
            ready: false,
            message: 'The run environment is not ready. It is being built. Try again in a few minutes.',
        })
        expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
    })

    it('starts a runner from the image of the study url, and answers with a way to it', async () => {
        const study = await studyWithImage({ imageVersion: '2.0' })

        const answer = await ensureRunner(study.id, db)

        const [run] = microvms.commandCalls(RunMicrovmCommand)
        expect(run.args[0].input).toMatchObject({
            imageIdentifier: imageArn,
            imageVersion: '2.0',
            executionRoleArn: config.executionRoleArn,
            egressNetworkConnectors: [config.egressConnectorArn],
            idlePolicy: { maxIdleDurationSeconds: 20 * 60, autoResumeEnabled: true },
            logging: { cloudWatch: { logGroup: config.runnerLogGroup } },
        })
        // The id lets the IDE's sync tell a new, empty runner from the one its record is about.
        expect(answer).toMatchObject({
            ready: true,
            id: 'runner-new',
            endpoint: 'https://abc.lambda-microvm.example',
            token: 'the-runner-token',
            commandLines: { r: 'Rscript %f' },
        })
    })

    // The service logs the run hook payload, and the variables hold the sample-data credentials.
    it('hands the study variables to the runner by a short-lived address, not in the payload', async () => {
        const study = await studyWithImage({ imageVersion: '2.0' })

        await ensureRunner(study.id, db)

        const [run] = microvms.commandCalls(RunMicrovmCommand)
        expect(JSON.parse(run.args[0].input.runHookPayload!)).toEqual({ c: 'https://s3/launch-config' })
        const config = s3
            .commandCalls(PutObjectCommand)
            .find((call) => String(call.args[0].input.Key).startsWith('launch/'))
        expect(JSON.parse(String(config!.args[0].input.Body))).toEqual({ env: { DATA_PATH: 's3://bucket/sample' } })
    })

    it('makes the token for the runner port only, for one hour', async () => {
        const study = await studyWithImage({ imageVersion: '2.0' })
        const before = Date.now()

        const answer = await ensureRunner(study.id, db)

        const [token] = microvms.commandCalls(CreateMicrovmAuthTokenCommand)
        expect(token.args[0].input).toEqual({
            microvmIdentifier: 'runner-new',
            expirationInMinutes: 60,
            allowedPorts: [{ port: 8080 }],
        })
        if (!answer.ready) throw new Error('not ready')
        expect(answer.expiresAt).toBeGreaterThanOrEqual(before + 59 * 60_000)
    })

    it('records the runner so that the next request finds it', async () => {
        const study = await studyWithImage({ imageVersion: '2.0' })

        await ensureRunner(study.id, db)

        const record = s3
            .commandCalls(PutObjectCommand)
            .filter((call) => call.args[0].input.Key === `studies/${study.id}/runner.json`)
            .at(-1)
        expect(JSON.parse(String(record!.args[0].input.Body))).toEqual({
            microvmId: 'runner-new',
            imageVersion: '2.0',
            ideMicrovmId: 'ide-1',
        })
    })

    // Off the record, nothing would find the runner again, and the next request would start another.
    it('ends the runner it started when it cannot record it', async () => {
        const study = await studyWithImage({ imageVersion: '2.0' })
        s3.on(PutObjectCommand, { Key: `studies/${study.id}/runner.json` }).callsFake(async (input) => {
            if (String(input.Body).includes('runner-new')) throw new Error('S3 is down')
            return { ETag: '"claim"' }
        })
        s3.on(DeleteObjectCommand).resolves({})

        await expect(ensureRunner(study.id, db)).rejects.toThrow('S3 is down')
        expect(unrecordedTerminated).toEqual(['runner-new'])
    })

    // Two requests that both find no runner must not start two: the second would split the study's
    // terminals and files across VMs and leave one running untracked.
    describe('when two requests race to start the runner', () => {
        const preconditionFailed = () =>
            new S3ServiceException({ name: 'PreconditionFailed', $fault: 'client', $metadata: { httpStatusCode: 412 } })

        it('claims a study with no record only if nobody else has', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })

            await ensureRunner(study.id, db)

            const [claim] = s3.commandCalls(PutObjectCommand, { Key: `studies/${study.id}/runner.json` })
            expect(claim.args[0].input.IfNoneMatch).toBe('*')
            expect(JSON.parse(String(claim.args[0].input.Body))).toHaveProperty('claimedAt')
        })

        it('replaces an ended runner only if the record is still the one it read', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            s3.on(GetObjectCommand, { Key: `studies/${study.id}/runner.json` }).resolves({
                Body: body({ microvmId: 'runner-old', imageVersion: '2.0' }),
                ETag: '"old-etag"',
            })
            microvms.on(GetMicrovmCommand, { microvmIdentifier: 'runner-old' }).resolves({ state: 'TERMINATED' })

            await ensureRunner(study.id, db)

            const [claim] = s3.commandCalls(PutObjectCommand, { Key: `studies/${study.id}/runner.json` })
            expect(claim.args[0].input.IfMatch).toBe('"old-etag"')
        })

        it('uses the winner’s runner and starts none when it loses the claim', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            const key = `studies/${study.id}/runner.json`
            s3.on(GetObjectCommand, { Key: key })
                .rejectsOnce(new NoSuchKey({ message: 'none', $metadata: {} }))
                .resolves({ Body: body({ microvmId: 'runner-winner', imageVersion: '2.0', ideMicrovmId: 'ide-1' }) })
            s3.on(PutObjectCommand, { Key: key }).rejects(preconditionFailed())

            const answer = await ensureRunner(study.id, db)

            expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
            expect(answer).toMatchObject({ ready: true, id: 'runner-winner' })
        })

        it('says the runner is starting while another request holds a fresh claim', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            s3.on(GetObjectCommand, { Key: `studies/${study.id}/runner.json` }).resolves({
                Body: body({ claimedAt: Date.now() }),
            })

            const answer = await ensureRunner(study.id, db)

            expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
            expect(answer).toEqual({ ready: false, message: 'The run environment is starting.' })
        })

        it('takes over a claim left by a request that died', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            s3.on(GetObjectCommand, { Key: `studies/${study.id}/runner.json` }).resolves({
                Body: body({ claimedAt: Date.now() - 10 * 60_000 }),
                ETag: '"stale-claim"',
            })

            await ensureRunner(study.id, db)

            expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(1)
            const [claim] = s3.commandCalls(PutObjectCommand, { Key: `studies/${study.id}/runner.json` })
            expect(claim.args[0].input.IfMatch).toBe('"stale-claim"')
        })

        // Both requests come from the IDE VM that replaced the one the runner on record belongs to.
        it('starts one runner, and ends the old one once, when two requests come from a new IDE VM', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            const key = `studies/${study.id}/runner.json`
            ideMicrovmId = 'ide-2'
            // S3's conditional writes, so that the two requests race on one record.
            let etags = 1
            let current: { body: object; etag: string } | null = {
                body: { microvmId: 'runner-old', imageVersion: '2.0', ideMicrovmId: 'ide-1' },
                etag: '"e1"',
            }
            s3.on(GetObjectCommand, { Key: key }).callsFake(async () => {
                if (!current) throw new NoSuchKey({ message: 'none', $metadata: {} })
                return { Body: body(current.body), ETag: current.etag }
            })
            s3.on(PutObjectCommand, { Key: key }).callsFake(async (input) => {
                if (input.IfMatch && input.IfMatch !== current?.etag) throw preconditionFailed()
                if (input.IfNoneMatch && current) throw preconditionFailed()
                current = { body: JSON.parse(String(input.Body)), etag: `"e${++etags}"` }
                return { ETag: current.etag }
            })
            microvms.on(GetMicrovmCommand, { microvmIdentifier: 'runner-old' }).resolves({
                state: 'SUSPENDED',
                endpoint: 'old.lambda-microvm.example',
            })

            const answers = await Promise.all([ensureRunner(study.id, db), ensureRunner(study.id, db)])

            expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(1)
            const terminated = microvms.commandCalls(TerminateMicrovmCommand)
            expect(terminated).toHaveLength(1)
            expect(terminated[0].args[0].input.microvmIdentifier).toBe('runner-old')
            for (const answer of answers) {
                if (answer.ready) expect(answer.id).toBe('runner-new')
                else expect(answer).toEqual({ ready: false, message: 'The run environment is starting.' })
            }
            expect(answers.some((answer) => answer.ready)).toBe(true)
        })
    })

    // https://github.com/safeinsights/iac/pull/256#discussion_r4931913305
    // A new IDE VM has no sync record. With the old runner it would pull back every file the
    // researcher deleted in the app since that runner last synced, and make .conflict files.
    describe('when the study has a new IDE VM', () => {
        const runnerRecord = (studyId: string, record: object) =>
            s3.on(GetObjectCommand, { Key: `studies/${studyId}/runner.json` }).resolves({
                Body: body(record),
                ETag: '"runner-etag"',
            })

        beforeEach(() => {
            microvms.on(GetMicrovmCommand, { microvmIdentifier: 'runner-old' }).resolves({
                state: 'SUSPENDED',
                endpoint: 'old.lambda-microvm.example',
            })
        })

        it('starts a new runner and ends the one the old IDE used', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            runnerRecord(study.id, { microvmId: 'runner-old', imageVersion: '2.0', ideMicrovmId: 'ide-1' })
            ideMicrovmId = 'ide-2'

            const answer = await ensureRunner(study.id, db)

            expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(1)
            const terminated = microvms.commandCalls(TerminateMicrovmCommand)
            expect(terminated).toHaveLength(1)
            expect(terminated[0].args[0].input.microvmIdentifier).toBe('runner-old')
            expect(answer).toMatchObject({ ready: true, id: 'runner-new' })
            const [claim] = s3.commandCalls(PutObjectCommand, { Key: `studies/${study.id}/runner.json` })
            expect(claim.args[0].input.IfMatch).toBe('"runner-etag"')
        })

        it('keeps the runner, and ends nothing, while the IDE VM is the same', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            runnerRecord(study.id, { microvmId: 'runner-old', imageVersion: '2.0', ideMicrovmId: 'ide-1' })

            const answer = await ensureRunner(study.id, db)

            expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
            expect(microvms.commandCalls(TerminateMicrovmCommand)).toHaveLength(0)
            expect(answer).toMatchObject({ ready: true, id: 'runner-old' })
        })

        // A record from before runners were tied to an IDE VM cannot show which IDE it synced with.
        it('starts a new runner for a record that names no IDE VM', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            runnerRecord(study.id, { microvmId: 'runner-old', imageVersion: '2.0' })

            const answer = await ensureRunner(study.id, db)

            expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(1)
            expect(answer).toMatchObject({ ready: true, id: 'runner-new' })
        })

        it('still answers with the new runner when the old one cannot be ended', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            runnerRecord(study.id, { microvmId: 'runner-old', imageVersion: '2.0', ideMicrovmId: 'ide-1' })
            ideMicrovmId = 'ide-2'
            const failure = new Error('terminate failed')
            microvms.on(TerminateMicrovmCommand).rejects(failure)
            const warn = vi.spyOn(logger, 'warn')

            const answer = await ensureRunner(study.id, db)

            expect(answer).toMatchObject({ ready: true, id: 'runner-new' })
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('runner-old'), failure)
            warn.mockRestore()
        })

        it('says the runner is starting while the IDE VM is not on record', async () => {
            const study = await studyWithImage({ imageVersion: '2.0' })
            runnerRecord(study.id, { microvmId: 'runner-old', imageVersion: '2.0', ideMicrovmId: 'ide-1' })
            ideMicrovmId = null

            const answer = await ensureRunner(study.id, db)

            expect(answer).toEqual({ ready: false, message: 'The run environment is starting.' })
            expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
            expect(microvms.commandCalls(TerminateMicrovmCommand)).toHaveLength(0)
        })
    })

    it.each(['RUNNING', 'SUSPENDED'] as const)('uses the runner the study has when it is %s', async (state) => {
        const study = await studyWithImage({ imageVersion: '2.0' })
        s3.on(GetObjectCommand, { Key: `studies/${study.id}/runner.json` }).resolves({
            Body: body({ microvmId: 'runner-old', imageVersion: '2.0', ideMicrovmId: 'ide-1' }),
        })
        microvms.on(GetMicrovmCommand).resolves({ state, endpoint: 'old.lambda-microvm.example' })

        const answer = await ensureRunner(study.id, db)

        expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
        expect(answer).toMatchObject({ ready: true, endpoint: 'https://old.lambda-microvm.example' })
        expect(microvms.commandCalls(CreateMicrovmAuthTokenCommand)[0].args[0].input.microvmIdentifier).toBe(
            'runner-old',
        )
    })

    // The spec's rule. A researcher's open terminals are on this VM; replacing it under them would
    // leave them on one runner while the files sync with another.
    it('keeps a runner that is in use on the image version it started with', async () => {
        const study = await studyWithImage({ imageVersion: '3.0' })
        s3.on(GetObjectCommand, { Key: `studies/${study.id}/runner.json` }).resolves({
            Body: body({ microvmId: 'runner-old', imageVersion: '2.0', ideMicrovmId: 'ide-1' }),
        })

        const answer = await ensureRunner(study.id, db)

        expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
        expect(answer).toMatchObject({ ready: true, id: 'runner-old' })
    })

    it('starts a new runner, on the current image version, when the one on record has ended', async () => {
        const study = await studyWithImage({ imageVersion: '3.0' })
        s3.on(GetObjectCommand, { Key: `studies/${study.id}/runner.json` }).resolves({
            Body: body({ microvmId: 'runner-old', imageVersion: '2.0' }),
        })
        microvms.on(GetMicrovmCommand, { microvmIdentifier: 'runner-old' }).resolves({ state: 'TERMINATED' })
        microvms.on(GetMicrovmCommand, { microvmIdentifier: 'runner-new' }).resolves({
            state: 'RUNNING',
            endpoint: 'abc.lambda-microvm.example',
        })

        await ensureRunner(study.id, db)

        expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(1)
        expect(microvms.commandCalls(RunMicrovmCommand)[0].args[0].input.imageVersion).toBe('3.0')
    })
})
