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
import { LambdaMicrovmsClient, RunMicrovmCommand, TerminateMicrovmCommand } from '@aws-sdk/client-lambda-microvms'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { ActionFailure } from '@/lib/errors'
import { ensureMicrovm, NO_CODE_ENV_MESSAGE } from './workspaces'
import launchConfigExample from './contract/launch-config.json'
import pullResponseExample from './contract/pull-response.json'

vi.mock(import('@/server/config'), async (importOriginal) => ({
    ...(await importOriginal()),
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
const body = (value: object) =>
    ({ transformToString: async () => JSON.stringify(value) }) as unknown as GetObjectCommandOutput['Body']
vi.mock('@/server/workspace-files', () => ({
    studyFileStore: async () => ({
        list: async () =>
            Object.entries(storedFiles).map(([name, body]) => ({
                name,
                size: body.length,
                mtime: new Date(1_800_000_000_000),
            })),
        presign: async (studyId: string, name: string, expiresIn: number) =>
            `https://s3/${studyId}/${name}?expires=${expiresIn}`,
    }),
}))
const codeEnvState = vi.hoisted(() => ({ missing: false }))
const testCodeEnv = { settings: { environment: [{ name: 'DB_PASSWORD', value: 'hunter2' }] } }
vi.mock('@/server/db/queries', () => ({
    fetchCodeEnvForStudyId: async () => testCodeEnv,
    fetchCodeEnvForStudyIdOrNull: async () => (codeEnvState.missing ? null : testCodeEnv),
    fetchStudyMainCodeFileName: async () => 'Main.R',
}))
const panel = vi.hoisted(() => ({ title: 'Pacing', facts: [], studyPath: '/lab/study/1/view' }))
vi.mock('./study-panel', () => ({ studyPanel: async () => panel }))
// Plain functions, not vi.fn(): the suite resets mock implementations between tests.
vi.mock('@/server/request-context', () => ({ currentDb: () => ({}) }))
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: async () => 'https://s3/config' }))

const ssm = mockClient(SSMClient)
const s3 = mockClient(S3Client)
const microvms = mockClient(LambdaMicrovmsClient)
const secrets = mockClient(SecretsManagerClient)
const studyId = '01a11e77-c475-76d9-a1c2-765bf7fd232d'

beforeEach(() => {
    codeEnvState.missing = false
    vi.stubEnv('MICROVM_CONFIG_PARAMETER', '/safeinsights/microvm-ide-test')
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
// The IDE's /ide page shows an ActionFailure's text; any other error reads "Something went wrong".
it('names the missing code environment, and launches nothing, when the study has none', async () => {
    codeEnvState.missing = true

    await expect(ensureMicrovm(studyId)).rejects.toThrow(ActionFailure)
    await expect(ensureMicrovm(studyId)).rejects.toThrow(NO_CODE_ENV_MESSAGE)
    expect(NO_CODE_ENV_MESSAGE).toMatch(/code environment/)
    expect(microvms.commandCalls(RunMicrovmCommand)).toHaveLength(0)
    expect(s3.commandCalls(PutObjectCommand)).toHaveLength(0)
})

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

// The launch config holds only a short-lived url per file; the MicroVM downloads the bytes itself.
it('gives each file its mtime, its size and a five-minute download url', async () => {
    await ensureMicrovm(studyId)

    const main = launchConfig().study.files.find((file: { path: string }) => file.path === 'Main.R')
    expect(main).toEqual({
        path: 'Main.R',
        mtime: 1_800_000_000,
        size: 8,
        url: `https://s3/${studyId}/Main.R?expires=300`,
    })
})

// Lambda logs the run hook payload; a code environment's variables and a synced .Renviron can hold credentials.
it('keeps the environment and the files out of the run hook payload, in the launch config', async () => {
    await ensureMicrovm(studyId)

    const payload = microvms.commandCalls(RunMicrovmCommand)[0].args[0].input.runHookPayload!
    expect(JSON.parse(payload)).toEqual({ c: 'https://s3/config' })
    expect(launchConfig().env).toEqual({ DB_PASSWORD: 'hunter2', SI_IDE: 'true' })
})

// The research packages (marsU, dataorg, osenclave) expect no Trusted Output App in the IDE when this
// is set. A code environment's own variables must not turn it off.
it('marks the environment as the IDE, over a code environment variable of the same name', async () => {
    testCodeEnv.settings.environment.push({ name: 'SI_IDE', value: 'false' })
    try {
        await ensureMicrovm(studyId)
    } finally {
        testCodeEnv.settings.environment.pop()
    }

    expect(launchConfig().env.SI_IDE).toBe('true')
})

// Each study has its own browser origin, so a new IDE tab has no saved layout: the IDE opens this file.
it('names the study main file, which the IDE opens at start', async () => {
    await ensureMicrovm(studyId)

    expect(launchConfig().mainFile).toBe('Main.R')
})

it('sends what the IDE shows about the study', async () => {
    await ensureMicrovm(studyId)

    expect(launchConfig().panel).toEqual(panel)
})

it('tells the MicroVM where to push and pull the study files, and with which token', async () => {
    await ensureMicrovm(studyId)

    expect(launchConfig().sync).toEqual({
        url: expect.stringMatching(/\/api\/microvm\/files$/),
        token: expect.any(String),
        identity: { studyId },
    })
})

// The example si-hooks is tested against (see src/app/api/microvm/files/contract.test.ts): every field the app writes
// must be one si-hooks knows, and each file carries every field it reads.
it('writes a launch config with the fields of the si-hooks contract example', async () => {
    await ensureMicrovm(studyId)

    const config = launchConfig()
    const exampleFileKeys = Object.keys(launchConfigExample.study.files[0]).sort()
    expect(Object.keys(config).sort()).toEqual(Object.keys(launchConfigExample).sort())
    expect(Object.keys(config.study.files[0]).sort()).toEqual(exampleFileKeys)
    expect(Object.keys(pullResponseExample.files[0]).sort()).toEqual(exampleFileKeys)
    expect(Object.keys(config.sync).sort()).toEqual(Object.keys(launchConfigExample.sync).sort())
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

    // Off the record, nothing would find the VM again, and the retry would start another.
    it('ends the VM it started when it cannot record it', async () => {
        s3.on(PutObjectCommand, { Key: `studies/${studyId}/microvm.json` }).callsFake(async (input) => {
            if (String(input.Body).includes('microvm-new')) throw new Error('S3 is down')
            return { ETag: '"claim"' }
        })
        s3.on(DeleteObjectCommand).resolves({})
        microvms.on(TerminateMicrovmCommand).resolves({})

        await expect(ensureMicrovm(studyId)).rejects.toThrow('S3 is down')
        const [terminated] = microvms.commandCalls(TerminateMicrovmCommand)
        expect(terminated.args[0].input).toEqual({ microvmIdentifier: 'microvm-new' })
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
