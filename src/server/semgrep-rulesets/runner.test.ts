import { InvokeCommand } from '@aws-sdk/client-lambda'
import { describe, expect, it, vi } from '@/tests/unit.helpers'
import {
    passingGate,
    RUNNER_FUNCTION,
    stubRunner,
    stubTestRunner,
    testResponse,
} from '@/tests/semgrep-rules-s3.helpers'
import { TEST_RUN_DEADLINE_MS, type TestResponse } from '../../../services/semgrep-runner/protocol'
import { invokeGate, invokeScan, invokeTest, SemgrepRunnerFailed, TEST_INVOKE_TIMEOUT_MS } from './runner'

describe('invokeGate', () => {
    it('invokes the runner in gate mode and returns its response', async () => {
        const lambda = stubRunner()

        expect(await invokeGate('v3', RUNNER_FUNCTION)).toEqual(passingGate('v3'))
        expect(lambda.commandCalls(InvokeCommand)[0].args[0].input).toEqual({
            FunctionName: RUNNER_FUNCTION,
            Payload: JSON.stringify({ mode: 'gate', rulesetVersion: 'v3' }),
        })
    })

    it('maps a function error', async () => {
        stubRunner(() => ({ functionError: 'Task timed out' }))
        await expect(invokeGate('v3', RUNNER_FUNCTION)).rejects.toMatchObject({ code: 'runner-failed' })
    })

    it('maps a payload that is not a gate response', async () => {
        stubRunner(() => ({ payload: '{"mode":"scan"}' }))
        await expect(invokeGate('v3', RUNNER_FUNCTION)).rejects.toMatchObject({ code: 'runner-response-invalid' })
    })

    it('maps a call that hit the invoke timeout', async () => {
        vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
        stubRunner(() => {
            throw Object.assign(new Error('Request aborted'), { name: 'AbortError' })
        })

        const error = await invokeGate('v3', RUNNER_FUNCTION).catch((e: unknown) => e)
        expect(error).toBeInstanceOf(SemgrepRunnerFailed)
        expect(error).toMatchObject({ code: 'runner-timeout' })
    })
})

describe('invokeTest', () => {
    const request = {
        mode: 'test' as const,
        rules: [{ path: 'secrets.yaml', content: 'rules: []' }],
        files: [{ path: 'secrets.r', content: '' }],
    }

    it('sends the request in test mode and returns the response', async () => {
        const reply = testResponse({ outcome: 'FINDINGS-FOUND' })
        const lambda = stubTestRunner(() => reply)

        expect(await invokeTest(request, RUNNER_FUNCTION)).toEqual(reply)
        expect(JSON.parse(String(lambda.commandCalls(InvokeCommand)[0].args[0].input.Payload))).toEqual(request)
    })

    it('maps a payload that is not a test response', async () => {
        stubRunner(() => passingGate('v1'))
        await expect(invokeTest(request, RUNNER_FUNCTION)).rejects.toMatchObject({ code: 'runner-response-invalid' })
    })

    it('refuses a reply whose fields the run summary reads but the runner renamed', async () => {
        stubTestRunner(() => ({ ...testResponse(), error: 'renamed-error' }) as unknown as TestResponse)
        await expect(invokeTest(request, RUNNER_FUNCTION)).rejects.toMatchObject({ code: 'runner-response-invalid' })
    })

    it('keeps the line of a Semgrep error, which the editor marks', async () => {
        const error = { message: 'Syntax error', path: 'secrets.r', spans: [{ start: { line: 12 } }] }
        stubTestRunner(() => testResponse({ outcome: 'PARTIALLY-SCANNED', errors: [error] }))

        expect((await invokeTest(request, RUNNER_FUNCTION)).errors).toEqual([error])
    })

    it('drops a malformed Semgrep error location instead of refusing the reply', async () => {
        const error = { message: 'Syntax error', path: 'secrets.r', spans: [{ start: {} }] }
        stubTestRunner(() => testResponse({ errors: [error] } as unknown as Partial<TestResponse>))

        expect((await invokeTest(request, RUNNER_FUNCTION)).errors).toEqual([
            { message: 'Syntax error', path: 'secrets.r' },
        ])
    })

    it('gives up after the runner stops a test run, so its "did not complete" reply arrives', () => {
        expect(TEST_RUN_DEADLINE_MS).toBeLessThan(TEST_INVOKE_TIMEOUT_MS)
    })
})

describe('invokeScan', () => {
    const request = { rulesetVersion: 'v3', submission: { bucket: 'b', prefix: 'p' } }
    const scan = { mode: 'scan', rulesetVersion: 'v3', outcome: 'NO-FINDINGS', log: 'Semgrep Scan: no findings' }

    it('returns the scan response of the runner', async () => {
        const reply = { ...scan, semgrepJson: null }
        stubRunner(() => ({ payload: JSON.stringify(reply) }))
        expect(await invokeScan(request, RUNNER_FUNCTION)).toEqual(reply)
    })

    it.each([
        { fault: 'no outcome', reply: { ...scan, semgrepJson: null, outcome: undefined } },
        { fault: 'an unknown outcome', reply: { ...scan, semgrepJson: null, outcome: 'CLEAN' } },
        { fault: 'an unknown error code', reply: { ...scan, semgrepJson: null, error: 'out of disk' } },
    ])('refuses a scan response with $fault', async ({ reply }) => {
        stubRunner(() => ({ payload: JSON.stringify(reply) }))
        await expect(invokeScan(request, RUNNER_FUNCTION)).rejects.toMatchObject({ code: 'runner-response-invalid' })
    })
})
