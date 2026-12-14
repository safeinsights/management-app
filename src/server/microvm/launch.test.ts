import { gunzipSync } from 'node:zlib'
import { beforeEach, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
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
vi.mock('@/server/workspace-files', () => ({
    studyFileStore: async () => ({
        list: async () =>
            Object.entries(storedFiles).map(([name, body]) => ({ name, size: body.length, mtime: new Date(0) })),
        read: async (_studyId: string, name: string) => Buffer.from(storedFiles[name]),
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

const inlineStudy = (payload: string) => {
    const { f } = JSON.parse(payload)
    return JSON.parse(gunzipSync(Buffer.from(f, 'base64')).toString())
}

// A new MicroVM must get back every file the last one synced, a .Rprofile or an empty file included.
it('sends every stored file to a new MicroVM', async () => {
    await ensureMicrovm(studyId)

    const study = inlineStudy(microvms.commandCalls(RunMicrovmCommand)[0].args[0].input.runHookPayload!)
    expect(study.files.map((file: { path: string }) => file.path).sort()).toEqual(['.Rprofile', 'Main.R', 'empty.R'])
})

// Lambda logs the run hook payload, and a code environment's variables can hold credentials.
it('keeps the environment out of the run hook payload and in the launch config', async () => {
    await ensureMicrovm(studyId)

    const payload = microvms.commandCalls(RunMicrovmCommand)[0].args[0].input.runHookPayload!
    expect(inlineStudy(payload).env).toBeUndefined()
    expect(payload).not.toContain('hunter2')
    const config = s3
        .commandCalls(PutObjectCommand)
        .map((call) => call.args[0].input)
        .find((input) => input.Key!.startsWith('launch/'))!
    expect(JSON.parse(config.Body as string).env).toEqual({ DB_PASSWORD: 'hunter2' })
})
