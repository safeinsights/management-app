// The gate checks that need no files, S3 or Semgrep process, so the rule editor in the browser can
// judge a test run with the same rules as the publish gate.
import {
    GATE_FAILURE_MAX_CHARS,
    GATE_FAILURES_CAP,
    type GATE_CHECKS,
    type GateCheck,
    type SemgrepTestsResult,
    type TestResponse,
} from './protocol.ts'

export type GateCheckName = (typeof GATE_CHECKS)[number]

export function gateCheck(name: GateCheckName, failures: string[]): GateCheck {
    const distinct = [...new Set(failures)].map((failure) => failure.slice(0, GATE_FAILURE_MAX_CHARS))
    const kept = distinct.slice(0, GATE_FAILURES_CAP)
    const omitted = distinct.length - kept.length
    return {
        name,
        passed: distinct.length === 0,
        failures: kept,
        ...(omitted > 0 ? { failuresOmitted: omitted } : {}),
    }
}

// On an annotation error the fixture test exits without JSON and names the cause only on stderr.
const FIXTURE_ERROR_LINE = /rule id mismatch|^Failing due to /

// The stderr of the fixture test must already have the work dir stripped.
export function evaluateFixtures(
    tests: SemgrepTestsResult | null,
    testsError: TestResponse['testsError'],
    stderr = '',
): GateCheck {
    if (!tests || testsError) {
        const causes = stderr
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => FIXTURE_ERROR_LINE.test(line))
        return gateCheck('fixtures', [`fixture test output unavailable (${testsError ?? 'no output'})`, ...causes])
    }
    const failures: string[] = []
    let checks = 0
    for (const [file, result] of Object.entries(tests.results)) {
        for (const [id, check] of Object.entries(result.checks)) {
            checks++
            if (check.passed) continue
            const matches = Object.values(check.matches)
            const expected = matches.flatMap((match) => match.expected_lines)
            const reported = matches.flatMap((match) => match.reported_lines)
            failures.push(
                `${file}: ${id} failed (expected lines ${expected.join(', ') || 'none'}, reported ${reported.join(', ') || 'none'})`,
            )
        }
    }
    for (const [file, fixtest] of Object.entries(tests.fixtest_results)) {
        if (!fixtest.passed) failures.push(`${file}: autofix test failed`)
    }
    if (checks === 0) failures.push('no fixture checks ran')
    for (const file of tests.config_missing_tests) failures.push(`${file}: rule file has no test file`)
    return gateCheck('fixtures', failures)
}
