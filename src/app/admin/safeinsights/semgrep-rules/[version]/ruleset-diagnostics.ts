import { isMap, isNode, isSeq, LineCounter, parseDocument } from 'yaml'
import { testRunTarget, type TestRunTarget } from '@/lib/semgrep-rulesets/test-run'
import type { RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import type {
    SemgrepError,
    SemgrepFinding,
    SemgrepTestsResult,
    TestResponse,
} from '../../../../../../services/semgrep-runner/protocol'

export type LineDiagnostic = { line: number; severity: 'error' | 'warning' | 'info'; message: string }

const REQUIRED_RULE_KEYS = ['id', 'message', 'severity', 'languages']
// One of these says what a rule matches: a search rule, a taint rule or a Semgrep "match" rule.
const MATCH_KEYS = ['pattern', 'patterns', 'pattern-either', 'pattern-regex', 'pattern-sources', 'match']

// Syntax and shape only: `semgrep --validate` in the gate is the full check.
export function yamlDiagnostics(content: string): LineDiagnostic[] {
    const lineCounter = new LineCounter()
    const doc = parseDocument(content, { lineCounter })
    if (doc.errors.length > 0) {
        return doc.errors.map((error) => ({
            line: error.linePos?.[0].line ?? 1,
            severity: 'error',
            message: error.message.split('\n')[0],
        }))
    }
    const rules = isMap(doc.contents) ? doc.contents.get('rules', true) : null
    if (!isSeq(rules)) return [{ line: 1, severity: 'error', message: 'A rule file needs a top-level "rules:" list' }]

    return rules.items.flatMap((rule) => {
        const line = lineCounter.linePos(isNode(rule) ? (rule.range?.[0] ?? 0) : 0).line
        if (!isMap(rule)) return [{ line, severity: 'error' as const, message: 'Each rule must be a mapping' }]
        const missing = REQUIRED_RULE_KEYS.filter((key) => !rule.has(key))
        if (!MATCH_KEYS.some((key) => rule.has(key))) missing.push('a pattern')
        if (missing.length === 0) return []
        return [{ line, severity: 'error' as const, message: `Rule is missing ${missing.join(', ')}` }]
    })
}

const sameTarget = (a: TestRunTarget, b: TestRunTarget) =>
    a.kind === 'scratch' ? b.kind === 'scratch' && a.name === b.name : b.kind === 'ruleset' && a.path === b.path

const findingSeverity = (severity: string): LineDiagnostic['severity'] => {
    if (severity === 'ERROR') return 'error'
    return severity === 'WARNING' ? 'warning' : 'info'
}

const findingDiagnostic = (finding: SemgrepFinding): LineDiagnostic => ({
    line: finding.start.line,
    severity: findingSeverity(finding.extra.severity),
    message: `${finding.check_id}: ${finding.extra.message}`,
})

// The runner keeps Semgrep's error objects loose; most carry spans with a start line.
const errorLine = (error: SemgrepError) =>
    (error as { spans?: { start?: { line?: number } }[] }).spans?.[0]?.start?.line ?? 1

// A Python traceback ends with the line that names the problem.
const lastLine = (text: string) => text.trim().split('\n').at(-1) ?? text

export function runDiagnostics(result: TestResponse | null, target: TestRunTarget): LineDiagnostic[] {
    if (!result) return []
    const findings = result.findings
        .filter((finding) => sameTarget(testRunTarget(finding.path), target))
        .map(findingDiagnostic)
    const errors = result.errors
        .filter((error) => error.path && sameTarget(testRunTarget(error.path), target))
        .map((error) => ({
            line: errorLine(error),
            severity: 'error' as const,
            message: error.message ?? 'Semgrep error',
        }))
    const configErrors = (result.tests?.config_with_errors ?? [])
        .filter((config) => sameTarget(testRunTarget(config.filename), target))
        .map((config) => ({ line: 1, severity: 'error' as const, message: lastLine(config.error) }))
    return [...errors, ...configErrors, ...findings]
}

export type FixtureLineStatus = 'passed' | 'missed' | 'unexpected'

export type FixtureLineResult = {
    ruleFile: string
    ruleId: string
    testFile: string
    line: number
    status: FixtureLineStatus
    annotation: 'ruleid' | 'ok' | null
}

const OK_ANNOTATION = /\bok:\s*([\w.,\s-]+)$/

// Semgrep's check ids can carry the rule file's path as dotted segments; annotations name the bare id.
const bareRuleId = (ruleId: string) => ruleId.split('.').at(-1) ?? ruleId

// Lines marked `ok:` for this rule: the annotation applies to the line below it.
function okLines(content: string, ruleId: string): number[] {
    return content.split('\n').flatMap((text, index) => {
        const ids = OK_ANNOTATION.exec(text)?.[1]
            .split(',')
            .map((id) => bareRuleId(id.trim()))
        return ids?.includes(bareRuleId(ruleId)) ? [index + 2] : []
    })
}

const storedPath = (runnerPath: string) => {
    const target = testRunTarget(runnerPath)
    return target.kind === 'ruleset' ? target.path : runnerPath
}

/**
 * One row for each `ruleid:` line (passed or missed), each `ok:` line (passed, or unexpected when the
 * rule fired), and each other line the rule fired on (unexpected).
 */
export function fixtureLineResults(tests: SemgrepTestsResult | null, files: RulesetDraftFile[]): FixtureLineResult[] {
    if (!tests) return []
    const contents = new Map(files.map((file) => [file.path, file.content]))
    const rows: FixtureLineResult[] = []
    for (const [ruleFile, { checks }] of Object.entries(tests.results)) {
        for (const [ruleId, check] of Object.entries(checks)) {
            for (const [testFile, match] of Object.entries(check.matches)) {
                const base = { ruleFile: storedPath(ruleFile), ruleId, testFile: storedPath(testFile) }
                const expected = new Set(match.expected_lines)
                const reported = new Set(match.reported_lines)
                const ok = new Set(okLines(contents.get(base.testFile) ?? '', ruleId))
                for (const line of expected) {
                    rows.push({ ...base, line, status: reported.has(line) ? 'passed' : 'missed', annotation: 'ruleid' })
                }
                for (const line of reported) {
                    if (expected.has(line)) continue
                    rows.push({ ...base, line, status: 'unexpected', annotation: ok.has(line) ? 'ok' : null })
                }
                for (const line of ok) {
                    if (!reported.has(line)) rows.push({ ...base, line, status: 'passed', annotation: 'ok' })
                }
            }
        }
    }
    return rows.sort((a, b) => a.testFile.localeCompare(b.testFile) || a.line - b.line)
}
