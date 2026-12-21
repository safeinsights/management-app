import { S3Client } from '@aws-sdk/client-s3'
import { parseRunnerConfig, type RulesetStorage } from './config.ts'
import { runnerRequestSchema, TEST_RUN_DEADLINE_MS, type RunnerRequest, type RunnerResponse } from './protocol.ts'
import { runRequest } from './run.ts'
import { spawnCommand } from './semgrep-command.ts'

// Leaves time to return the "did not complete" response before Lambda kills the invocation.
export const DEADLINE_MARGIN_MS = 15_000

let storage: RulesetStorage | undefined
function rulesetStorage(): RulesetStorage {
    if (!storage) {
        const { s3Endpoint, forcePathStyle, ...config } = parseRunnerConfig()
        storage = { ...config, s3: new S3Client({ forcePathStyle, endpoint: s3Endpoint }) }
    }
    return storage
}

type LambdaContext = { getRemainingTimeInMillis(): number }

// A Lambda timeout at or below the margin would abort every run before Semgrep starts; that is a
// deploy error, so it fails the invocation instead of reading as a scan that did not complete.
export function deadlineSignal(context: LambdaContext): AbortSignal {
    const remaining = context.getRemainingTimeInMillis()
    if (remaining <= DEADLINE_MARGIN_MS) {
        throw new Error(`Lambda timeout must be longer than ${DEADLINE_MARGIN_MS / 1000} s, ${remaining} ms left`)
    }
    return AbortSignal.timeout(remaining - DEADLINE_MARGIN_MS)
}

// The app gives up on a test run long before the Lambda timeout, so a test run stops at its own deadline.
export const runSignal = (
    request: RunnerRequest,
    context: LambdaContext,
    testDeadlineMs = TEST_RUN_DEADLINE_MS,
): AbortSignal =>
    request.mode === 'test'
        ? AbortSignal.any([deadlineSignal(context), AbortSignal.timeout(testDeadlineMs)])
        : deadlineSignal(context)

export const usesRulesBucket = (request: RunnerRequest) => request.mode === 'scan' || request.mode === 'gate'

function runSummary(response: RunnerResponse) {
    if (response.mode === 'gate') {
        const failures = response.checks.map((check) => [
            check.name,
            check.failures.length + (check.failuresOmitted ?? 0),
        ])
        return { passed: response.passed, failures: Object.fromEntries(failures) }
    }
    return { outcome: response.outcome, findings: response.mode === 'test' ? response.findings.length : undefined }
}

export function logRun(response: RunnerResponse, startedAt: number) {
    // Counts only: file names and code can be student data.
    console.warn(
        JSON.stringify({
            mode: response.mode,
            ...runSummary(response),
            error: response.error,
            durationMs: Date.now() - startedAt,
        }),
    )
}

export async function handler(event: unknown, context: LambdaContext): Promise<RunnerResponse> {
    const startedAt = Date.now()
    const request = runnerRequestSchema.parse(event)
    const response = await runRequest(request, {
        semgrep: spawnCommand,
        signal: runSignal(request, context),
        storage: usesRulesBucket(request) ? rulesetStorage() : undefined,
    })
    logRun(response, startedAt)
    return response
}
