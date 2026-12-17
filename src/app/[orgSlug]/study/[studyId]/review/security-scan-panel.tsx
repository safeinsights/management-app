import { ActionIcon, Badge, Group, Loader, Text, Tooltip } from '@mantine/core'
import { InfoIcon, WarningCircleIcon } from '@phosphor-icons/react/dist/ssr'
import type { JobScanResult } from '@/server/db/queries'
import { semanticColor } from '@/theme/tokens'
import { AnalysisPanel, ExpandableDetails } from './analysis-panel'

export function isScanPending(scan: JobScanResult | null | undefined) {
    return scan?.semgrep == null
}

const SCAN_VERDICTS = {
    PASSED: { label: 'Passed', color: 'green', textColor: semanticColor('success.text') },
    FAILED: { label: 'Needs review', color: 'yellow', textColor: semanticColor('warning.text') },
}

function ScanVerdict({ scan, hasError }: { scan: JobScanResult | null; hasError: boolean }) {
    const status = scan?.semgrep ?? null
    if (status === 'PASSED' || status === 'FAILED') {
        const verdict = SCAN_VERDICTS[status]
        return (
            <Badge component="span" variant="outline" color={verdict.color} c={verdict.textColor} role="status">
                {verdict.label}
            </Badge>
        )
    }
    if (status == null && !hasError) {
        return (
            <Group gap="xs" role="status">
                <Loader size="sm" aria-hidden />
                <Text size="sm" c="dimmed">
                    Security scan pending
                </Text>
            </Group>
        )
    }
    return (
        <Group gap="xs" role="status">
            <WarningCircleIcon size={20} aria-label="Scan unavailable" />
            <Text size="sm" c="dimmed">
                {scanUnavailableLabel(status)}
            </Text>
        </Group>
    )
}

// The tooltip is not in the DOM until it opens, so it opens on focus and touch as well as hover.
function SemgrepScanInfo() {
    return (
        <Tooltip
            label="Scans R and Python code for risky patterns and security issues like hard-coded credentials or injection risks."
            events={{ hover: true, focus: true, touch: true }}
            multiline
            maw={250}
        >
            <ActionIcon variant="transparent" size="xs" aria-label="About the Semgrep scan">
                <InfoIcon size={16} weight="fill" color={semanticColor('text.secondary')} />
            </ActionIcon>
        </Tooltip>
    )
}

function ScanResult({ scan, hasError }: { scan: JobScanResult | null; hasError: boolean }) {
    return (
        <Group gap="lg">
            <Group gap="xxs" wrap="nowrap">
                <Text size="sm">Semgrep scan</Text>
                <SemgrepScanInfo />
            </Group>
            <ScanVerdict scan={scan} hasError={hasError} />
        </Group>
    )
}

function scanUnavailableLabel(status: string | null) {
    if (status === 'NOT-RUN') return 'Security scan did not run'
    if (status === 'INDETERMINATE') return 'Security scan result is indeterminate'
    return 'Unable to load security scan results'
}

type ScanDetailLine = { key: number; text: string; isIndented: boolean; followsBlank: boolean }

// One Text per line keeps the indentation and blank-line breaks of the log readable without
// pre-formatted text, which the shared line clamp cannot cut through.
export function scanDetailLines(details: string): ScanDetailLine[] {
    const lines = details.split('\n')
    return lines.flatMap((line, i) =>
        line.trim()
            ? [{ key: i, text: line.trim(), isIndented: /^\s/.test(line), followsBlank: i > 0 && !lines[i - 1].trim() }]
            : [],
    )
}

function ScanDetailRow({ line }: { line: ScanDetailLine }) {
    return (
        <Text size="xs" ff="monospace" pl={line.isIndented ? 'md' : 0} mt={line.followsBlank ? 'xs' : 0}>
            {line.text}
        </Text>
    )
}

function RulesetVersion({ version }: { version: string | null }) {
    if (!version) return null
    return (
        <Text size="xs" c="dimmed">
            Semgrep ruleset {version}
        </Text>
    )
}

function ScanDetails({ details }: { details: string | null }) {
    if (!details) return null
    return (
        <ExpandableDetails testId="scan-details" showLabel="View full scan details" hideLabel="Hide full scan details">
            {scanDetailLines(details).map((line) => (
                <ScanDetailRow key={line.key} line={line} />
            ))}
        </ExpandableDetails>
    )
}

export function SecurityScanPanel({ scan, hasError }: { scan: JobScanResult | null; hasError: boolean }) {
    return (
        <AnalysisPanel
            title="Security scan log"
            description="Automated scans check code for certain kinds of vulnerabilities. Scan coverage varies by programming language. Not a substitute for independent review."
            testId="security-scan-results"
        >
            <ScanResult scan={scan} hasError={hasError} />
            <RulesetVersion version={scan?.rulesetVersion ?? null} />
            <ScanDetails details={scan?.details ?? null} />
        </AnalysisPanel>
    )
}
