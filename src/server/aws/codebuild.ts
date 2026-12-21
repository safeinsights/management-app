import { CodeBuildClient, StartBuildCommand } from '@aws-sdk/client-codebuild'
import { ENVIRONMENT_ID, env, getConfigValue } from '@/server/config'
import { pathForCodeEnvScanArtifacts, pathForStudyJobCode } from '@/lib/paths'
import { substituteEntryPointFile } from '@/lib/string'
import { MinimalJobInfo, MinimalStudyInfo } from '@/lib/types'
import { withS3Prefix } from './s3'

export async function codeBuildRepositoryUrl(info: MinimalStudyInfo) {
    return env.CODE_BUILD_REPOSITORY_DOMAIN + `/${info.orgSlug}/code-builds/${ENVIRONMENT_ID}`
}

async function buildCodeBuildEnvVars(webhookEndpoint: string, vars: Record<string, string | object>) {
    return Object.entries({
        WEBHOOK_SECRET: await getConfigValue('CODEBUILD_WEBHOOK_SECRET'),
        WEBHOOK_ENDPOINT: webhookEndpoint,
        // The CodeBuild project's default is the base environment's domain, so a PR preview's
        // webhooks would otherwise land on an app whose database does not have the job.
        ...(env.DOMAIN_NAME && { ASSIGNED_DOMAIN: env.DOMAIN_NAME }),
        ...vars,
    }).map(([name, value]) => ({ name, value: typeof value === 'object' ? JSON.stringify(value) : value }))
}

// Exported so tests can verify the inputs without mocking the AWS SDK, which vitest cannot do
// across its externalized CJS resolution boundary.
export async function buildTriggerBuildImageCommandInput(
    info: MinimalJobInfo & {
        codeEnvURL: string
        codeEntryPointFileName: string
        cmdLine: string
        containerLocation: string
    },
) {
    // Shell-quotes the filename so metacharacters don't break the containerizer's /bin/sh (OTTER-477).
    const cmd = substituteEntryPointFile(info.cmdLine, info.codeEntryPointFileName)
    return {
        projectName: env.CONTAINERIZER_PROJECT_NAME || `MgmntAppContainerizer-${ENVIRONMENT_ID}`,
        environmentVariablesOverride: await buildCodeBuildEnvVars('/api/services/containerizer', {
            ON_START_PAYLOAD: { jobId: info.studyJobId, status: 'JOB-PACKAGING' },
            ON_SUCCESS_PAYLOAD: { jobId: info.studyJobId, status: 'JOB-READY' },
            ON_FAILURE_PAYLOAD: { jobId: info.studyJobId, status: 'JOB-ERRORED' },
            STUDY_JOB_ID: info.studyJobId,
            S3_PATH: withS3Prefix(pathForStudyJobCode(info)),
            DOCKER_CMD_LINE: cmd,
            DOCKER_BASE_IMAGE_LOCATION: info.codeEnvURL,
            DOCKER_CODE_LOCATION: `${info.containerLocation}:${info.studyJobId}`,
        }),
    }
}

export async function triggerBuildImageForJob(
    info: MinimalJobInfo & {
        codeEnvURL: string
        codeEntryPointFileName: string
        cmdLine: string
        containerLocation: string
    },
) {
    const codebuild = new CodeBuildClient({})
    const result = await codebuild.send(new StartBuildCommand(await buildTriggerBuildImageCommandInput(info)))
    if (!result.build) throw new Error(`failed to start packaging. requestID: ${result.$metadata.requestId}`)
}

export async function triggerScanForCodeEnv(info: { codeEnvId: string; imageUrl: string }) {
    const codebuild = new CodeBuildClient({})
    const result = await codebuild.send(
        new StartBuildCommand({
            projectName: env.SCANNER_PROJECT_NAME || `MgmntAppScanner-${ENVIRONMENT_ID}`,
            environmentVariablesOverride: await buildCodeBuildEnvVars('/api/services/code-env-scan-results', {
                ON_START_PAYLOAD: { codeEnvId: info.codeEnvId, status: 'SCAN-RUNNING' },
                ON_SUCCESS_PAYLOAD: { codeEnvId: info.codeEnvId, status: 'SCAN-COMPLETE' },
                ON_FAILURE_PAYLOAD: { codeEnvId: info.codeEnvId, status: 'SCAN-FAILED' },
                SCAN_MODE: 'image',
                CODE_ENV_ID: info.codeEnvId,
                DOCKER_IMAGE_URL: info.imageUrl,
                ARTIFACTS_PATH: withS3Prefix(pathForCodeEnvScanArtifacts(info)),
            }),
        }),
    )
    if (!result.build) throw new Error(`failed to start scan. requestID: ${result.$metadata.requestId}`)
}

export type MicrovmImageBuildInfo = {
    url: string
    buildAttemptId: string
    urlHash: string
    layerHash: string
    layerSourceUri: string
}

// The build returns these payloads with its result merged in, so `url`, `buildAttemptId` and
// `layerHash` travel to the build and back: the webhook needs no state of its own to know which
// image, build and layer it is told of.
export async function buildTriggerMicrovmImageCommandInput(info: MicrovmImageBuildInfo) {
    const build = { url: info.url, buildAttemptId: info.buildAttemptId }
    return {
        projectName: env.MICROVM_IMAGE_PROJECT_NAME || `MgmntAppMicrovmImage-${ENVIRONMENT_ID}`,
        environmentVariablesOverride: await buildCodeBuildEnvVars('/api/services/microvm-image-results', {
            ON_START_PAYLOAD: { ...build, status: 'IMAGE-RUNNING' },
            ON_SUCCESS_PAYLOAD: { ...build, status: 'IMAGE-READY', layerHash: info.layerHash },
            ON_FAILURE_PAYLOAD: { ...build, status: 'IMAGE-FAILED', layerHash: info.layerHash },
            DOCKER_IMAGE_URL: info.url,
            URL_HASH: info.urlHash,
            LAYER_HASH: info.layerHash,
            LAYER_SOURCE_URI: info.layerSourceUri,
        }),
    }
}

export async function triggerMicrovmImageBuild(info: MicrovmImageBuildInfo) {
    const codebuild = new CodeBuildClient({})
    const result = await codebuild.send(new StartBuildCommand(await buildTriggerMicrovmImageCommandInput(info)))
    if (!result.build) throw new Error(`failed to start image build. requestID: ${result.$metadata.requestId}`)
}
