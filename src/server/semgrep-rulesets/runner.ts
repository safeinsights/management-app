import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'
import { z } from 'zod'
import { env } from '@/server/config'
import {
    gateResponseSchema,
    type GateResponse,
    type ScanRequest,
    type ScanResponse,
} from '../../../services/semgrep-runner/protocol'

// Below the 350 s after which the NAT gateway drops an idle connection. A gate runs Semgrep on rules
// and fixtures only, which takes well under a minute.
export const GATE_INVOKE_TIMEOUT_MS = 5 * 60_000

// The same NAT bound: a submission is a handful of code files.
export const SCAN_INVOKE_TIMEOUT_MS = GATE_INVOKE_TIMEOUT_MS

export type SemgrepRunnerFailure = 'runner-failed' | 'runner-timeout' | 'runner-response-invalid'

export class SemgrepRunnerFailed extends Error {
    name = 'SemgrepRunnerFailed'
    readonly code: SemgrepRunnerFailure

    constructor(code: SemgrepRunnerFailure, options?: { cause?: unknown }) {
        super(code, options)
        this.code = code
    }
}

// One attempt: an SDK retry would run the gate twice and could outlast the worker's timeout.
let client: LambdaClient | null = null
const lambdaClient = () => (client ??= new LambdaClient({ region: env.AWS_REGION || 'us-east-1', maxAttempts: 1 }))

// Only what the app reads from a scan; the runner's other fields pass through.
const scanResponseSchema = z.looseObject({
    mode: z.literal('scan'),
    rulesetVersion: z.string(),
    log: z.string().min(1),
    semgrepJson: z.string().nullable(),
    error: z.string().optional(),
})

async function invokeRunner<T>(
    functionName: string,
    request: object,
    timeoutMs: number,
    schema: z.ZodType<unknown>,
): Promise<T> {
    const signal = AbortSignal.timeout(timeoutMs)
    let result
    try {
        result = await lambdaClient().send(
            new InvokeCommand({ FunctionName: functionName, Payload: JSON.stringify(request) }),
            { abortSignal: signal },
        )
    } catch (error) {
        if (signal.aborted) throw new SemgrepRunnerFailed('runner-timeout', { cause: error })
        throw error
    }
    if (result.FunctionError) throw new SemgrepRunnerFailed('runner-failed')
    try {
        return schema.parse(JSON.parse(new TextDecoder().decode(result.Payload))) as T
    } catch (error) {
        throw new SemgrepRunnerFailed('runner-response-invalid', { cause: error })
    }
}

export const invokeGate = (version: string, functionName: string) =>
    invokeRunner<GateResponse>(
        functionName,
        { mode: 'gate', rulesetVersion: version },
        GATE_INVOKE_TIMEOUT_MS,
        gateResponseSchema,
    )

export const invokeScan = (request: Omit<ScanRequest, 'mode'>, functionName: string) =>
    invokeRunner<ScanResponse>(functionName, { mode: 'scan', ...request }, SCAN_INVOKE_TIMEOUT_MS, scanResponseSchema)
