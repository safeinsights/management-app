import { beforeEach, expect, it, vi } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { GetParameterCommand, ParameterNotFound, SSMClient } from '@aws-sdk/client-ssm'
import { getMicrovmConfig } from './config'

vi.mock('@/server/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/server/config')>()),
    DEPLOYED_ENV: true,
}))

const ssm = mockClient(SSMClient)
const parameterName = '/safeinsights/microvm-ide-v20260817'

beforeEach(() => {
    vi.stubEnv('MICROVM_CONFIG_PARAMETER', parameterName)
    ssm.reset()
    ssm.on(GetParameterCommand).resolves({ Parameter: { Value: JSON.stringify({ layerHash: 'layer-1' }) } })
})

// iac suffixes the name with the deploy slot, so the app reads whichever one its stack names.
it('reads the parameter that MICROVM_CONFIG_PARAMETER names', async () => {
    await getMicrovmConfig({ fresh: true })
    expect(ssm.commandCalls(GetParameterCommand)[0].args[0].input.Name).toBe(parameterName)
})

it('fails when a deployed environment does not name the parameter', async () => {
    vi.stubEnv('MICROVM_CONFIG_PARAMETER', undefined)
    await expect(getMicrovmConfig({ fresh: true })).rejects.toThrow('MICROVM_CONFIG_PARAMETER')
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(0)
})

// A missing parameter is a broken deploy, not an environment without the IDE.
it('fails when the named parameter does not exist', async () => {
    ssm.on(GetParameterCommand).rejects(new ParameterNotFound({ message: 'not found', $metadata: {} }))
    await expect(getMicrovmConfig({ fresh: true })).rejects.toBeInstanceOf(ParameterNotFound)
})

// The launch path reads the settings on every request, so it keeps them.
it('reads the settings once for ordinary callers', async () => {
    await getMicrovmConfig({ fresh: true })
    ssm.resetHistory()
    await getMicrovmConfig()
    await getMicrovmConfig()
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(0)
})

// A deploy changes layerHash while this instance stays warm.
it('reads the settings again for a caller that asks for fresh ones, and keeps what it read', async () => {
    await getMicrovmConfig({ fresh: true })
    ssm.on(GetParameterCommand).resolves({ Parameter: { Value: JSON.stringify({ layerHash: 'layer-2' }) } })
    expect((await getMicrovmConfig({ fresh: true }))?.layerHash).toBe('layer-2')
    expect((await getMicrovmConfig())?.layerHash).toBe('layer-2')
})
