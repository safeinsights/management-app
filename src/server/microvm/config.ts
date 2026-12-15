import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'
import { DEPLOYED_ENV, env } from '@/server/config'

export type MicrovmConfig = {
    // The hash of the IDE layer that every image carries. An image built on another hash is rebuilt.
    layerHash: string
    layerSourceUri: string
    // A code environment's image is named this plus the hash of its url.
    imageNamePrefix: string
    baseRepositoryName: string
    // The one image every study's IDE runs: SafeInsights' own, with the editor and its extensions.
    imageArn: string
    // Where runner VMs log.
    runnerLogGroup: string
    executionRoleArn: string
    egressConnectorArn: string
    sampleDataSecrets: string[]
    workspacesBucket: string
    logGroup: string
    ideDomain: string
    claudeApiKeySecret: string
    // HMAC key for launch tokens, which the IDE's CloudFront login function verifies.
    launchTokenSecret: string
}

let configPromise: Promise<MicrovmConfig | null> | undefined

// Written by iac's ManagementAppMicrovmStack under a per-slot name that the app stack passes in. No
// fallback name: a parameter left by another slot would point the IDE at that slot's resources.
const loadConfig = async (): Promise<MicrovmConfig> => {
    const name = env.MICROVM_CONFIG_PARAMETER
    if (!name) throw new Error('MICROVM_CONFIG_PARAMETER is not set in this deployed environment')
    const { Parameter } = await new SSMClient().send(new GetParameterCommand({ Name: name }))
    return JSON.parse(Parameter!.Value!)
}

// Null locally and in CI, which have no MicroVM stack: there the IDE cannot launch and study files
// live in the app bucket.
// `fresh` is for the callers that act on layerHash: a deploy changes it while this instance stays warm,
// and a build or a reconcile on the old value would undo what an instance with the new one did.
export function getMicrovmConfig(opts: { fresh?: boolean } = {}): Promise<MicrovmConfig | null> {
    if (!DEPLOYED_ENV) return Promise.resolve(null)
    if (opts.fresh) configPromise = undefined
    // A failed load is not cached, so the next request retries.
    configPromise ??= loadConfig().catch((e) => {
        configPromise = undefined
        throw e
    })
    return configPromise
}
