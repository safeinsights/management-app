import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'
import {
    DeleteObjectCommand,
    GetObjectCommand,
    type GetObjectCommandOutput,
    NoSuchKey,
    PutObjectCommand,
    S3Client,
    S3ServiceException,
} from '@aws-sdk/client-s3'
import { LambdaMicrovmsClient, RunMicrovmCommand } from '@aws-sdk/client-lambda-microvms'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { ensureMicrovm } from './workspaces'

vi.mock('@/server/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/server/config')>()),
    DEPLOYED_ENV: true,
}))
vi.mock('@/server/starter-code', () => ({
    initializeWorkspaceCodeFiles: async () => undefined,
}))
const storedFiles: Record<string, string> = vi.hoisted(() => ({
    'Main.R': 'print(1)',
    '.Rprofile': 'options(x = 1)',
    'empty.R': '',
}))
// Listed, then deleted before the launch reads them.
const deletedDuringLaunch: Set<string> = vi.hoisted(() => new Set())
const body = (value: object) =>
    ({ transformToString: async () => JSON.stringify(value) }) as unknown as GetObjectCommandOutput['Body']
vi.mock('@/server/workspace-files', () => ({
    studyFileStore: async () => ({
        list: async () =>
            Object.entries(storedFiles).map(([name, body]) => ({ name, size: body.length, mtime: new Date(0) })),
        read: async (_studyId: string, name: string) =>
            deletedDuringLaunch.has(name) ? null : Buffer.from(storedFiles[name]),
    }),
}))
vi.mock('@/server/db/queries', () => ({
    fetchCodeEnvForStudyId: async () => ({ settings: { environment: [{ name: 'DB_PASSWORD', value: 'hunter2' }] } }),
}))
// Plain functions, not vi.fn(): the suite resets mock implementations between tests.
vi.mock('@/server/request-context', () => ({ currentDb: () => ({}) }))
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: async () => 'https://s3/config' }))

const ssm = mockClient(SSMClient)
const s3 = mockClient(S3Client)
const microvms = mockClient(LambdaMicrovmsClient)
const secrets = mockClient(SecretsManagerClient)
const studyId = '01a11e77-c475-76d9-a1c2-765bf7fd232d'

beforeEach(() => {
    for (const client of [ssm, s3, microvms, secrets]) client.reset()
    deletedDuringLaunch.clear()
    ssm.on(GetParameterCommand).resolves({
        Parameter: {
            Value: JSON.stringify({
                imageArn: 'arn:aws:lambda:us-east-1:123456789012:microvm-image:research-ide-test',
                executionRoleArn: 'arn:aws:iam::123456789012:role/exec',
                egressConnectorArn: 'arn:aws:lambda:us-east-1:123456789012:network-connector:abc',
                sampleDataSecrets: [],
                workspacesBucket: 'workspaces',
                logGroup: '/aws/lambda-microvms/ide-test',
                claudeApiKeySecret: '',
            }),
        },
    })
    secrets.on(GetSecretValueCommand).resolves({ SecretString: '{}' })
    // No record: the study has no live MicroVM, so a launch is needed.
    s3.on(GetObjectCommand).rejects(new NoSuchKey({ message: 'none', $metadata: {} }))
    s3.on(PutObjectCommand).resolves({})
    microvms.on(RunMicrovmCommand).resolves({ microvmId: 'microvm-new' })
})

// The IDE is SafeInsights' own image for every study. A study's code runs on its runner, so the
// state of the code environment's image must not stand between a researcher and the editor.
it('launches the IDE from the one SafeInsights image, whatever the state of the run environment', async () => {
    expect(await ensureMicrovm(studyId)).toEqual({ microvmId: 'microvm-new' })

    const [run] = microvms.commandCalls(RunMicrovmCommand)
    expect(run.args[0].input.imageIdentifier).toBe(
        'arn:aws:lambda:us-east-1:123456789012:microvm-image:research-ide-test',
    )
    expect(run.args[0].input.imageVersion).toBeUndefined()
})

const launchConfig = () => {
    const put = s3
        .commandCalls(PutObjectCommand)
        .map((call) => call.args[0].input)
        .find((input) => input.Key!.startsWith('launch/'))!
    return JSON.parse(put.Body as string)
}

// A new MicroVM must get back every file the last one synced, a .Rprofile or an empty file included.
it('sends every stored file to a new MicroVM', async () => {
    await ensureMicrovm(studyId)

    const paths = launchConfig().study.files.map((file: { path: string }) => file.path)
    expect(paths.sort()).toEqual(['.Rprofile', 'Main.R', 'empty.R'])
})

it('does not bring back a file deleted while the launch listed the files', async () => {
    deletedDuringLaunch.add('Main.R')
    await ensureMicrovm(studyId)

    const paths = launchConfig().study.files.map((file: { path: string }) => file.path)
    expect(paths.sort()).toEqual(['.Rprofile', 'empty.R'])
})

// Lambda logs the run hook payload; a code environment's variables and a synced .Renviron can hold credentials.
it('keeps the environment and the files out of the run hook payload, in the launch config', async () => {
    await ensureMicrovm(studyId)

    const payload = microvms.commandCalls(RunMicrovmCommand)[0].args[0].input.runHookPayload!
    expect(JSON.parse(payload)).toEqual({ c: 'https://s3/config' })
    expect(launchConfig().env).toEqual({ DB_PASSWORD: 'hunter2' })
})

describe('when two requests race to launch the IDE', () => {
    it('launches nothing while another request holds a fresh claim', async () => {
        s3.on(GetObjectCommand).resolves({ Body: body({ claimedAt: Date.now() }), ETag: '"claim"' })

        expect(await ensureMicrovm(studyId)).toEqual({ microvmId: null })
        expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
    })

    it('launches nothing when another request claims first', async () => {
        s3.on(PutObjectCommand).rejects(
            new S3ServiceException({
                name: 'PreconditionFailed',
                $fault: 'client',
                $metadata: { httpStatusCode: 412 },
            }),
        )

        expect(await ensureMicrovm(studyId)).toEqual({ microvmId: null })
        expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
    })

    it('releases its claim when the launch fails, so the next request can retry', async () => {
        s3.on(PutObjectCommand).resolves({ ETag: '"mine"' })
        s3.on(DeleteObjectCommand).resolves({})
        microvms.on(RunMicrovmCommand).rejects(new Error('quota'))

        await expect(ensureMicrovm(studyId)).rejects.toThrow('quota')
        const [release] = s3.commandCalls(DeleteObjectCommand)
        expect(release.args[0].input).toMatchObject({ Key: `studies/${studyId}/microvm.json`, IfMatch: '"mine"' })
    })
})
