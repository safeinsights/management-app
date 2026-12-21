// Relative, not `@/`: next.config.ts loads this file, where the path alias may not resolve.
import { type DeployEnv, sentryDeployOptionsFromEnv } from './sentry-deploy'

// Emitted from the proxy because a nonce is per-request. Production only, as `next dev` needs
// 'unsafe-eval' (OTTER-721).
export const CSP_NONCE_HEADER = 'x-csp-nonce'

export const isCspEnabled = (nodeEnv: string | undefined) => nodeEnv === 'production'

export const CSP_HEADER = 'Content-Security-Policy'

export const REPORTING_ENDPOINTS_HEADER = 'Reporting-Endpoints'

const CSP_REPORT_GROUP = 'csp-report'

// Also sent from next.config.ts, for responses the proxy skips. Where both set the header, Next keeps
// only the proxy's, so the nonce policy must repeat these (SIINFOSEC-1460/1461, ZAP-10055).
const FRAME_ANCESTORS_DIRECTIVE = "frame-ancestors 'none'"

export const STATIC_CSP_DIRECTIVES = [
    FRAME_ANCESTORS_DIRECTIVE,
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
]

export function generateNonce(): string {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return btoa(String.fromCharCode(...bytes))
}

export function cspReportUrl(dsn: string | undefined, env: DeployEnv = {}): string | undefined {
    if (!dsn) return undefined
    try {
        const { username, host, pathname } = new URL(dsn)
        const projectId = pathname.replaceAll('/', '')
        if (!username || !projectId) return undefined
        const { environment, release } = sentryDeployOptionsFromEnv(env)
        const params = new URLSearchParams({
            sentry_key: username,
            sentry_environment: environment,
            sentry_release: release,
        })
        return `https://${host}/api/${projectId}/security/?${params}`
    } catch {
        return undefined
    }
}

export function reportingEndpointsValue(reportUrl: string): string {
    return `${CSP_REPORT_GROUP}="${reportUrl}"`
}

export function cspHeaderValue(nonce: string, reportUrl?: string): string {
    const directives = [
        // 'strict-dynamic' lets Next's bootstrap scripts load the chunks they pull in, which a
        // host allowlist cannot express reliably.
        `script-src 'nonce-${nonce}' 'strict-dynamic' https: 'unsafe-inline'`,
        // Clerk's session token poller runs its timers in a blob-URL worker. Listed explicitly so it
        // does not silently stop if 'strict-dynamic' is ever removed.
        "worker-src 'self' blob:",
        ...STATIC_CSP_DIRECTIVES,
    ]
    if (!reportUrl) return directives.join('; ')

    // A blocked frame is the clickjacking defence working, so frame-ancestors moves to a second,
    // unreported policy (OTTER-1186). It goes last, so script-src still opens a `;` segment, which is
    // where Next looks for the nonce.
    const reported = directives.filter((directive) => directive !== FRAME_ANCESTORS_DIRECTIVE)
    // report-uri is kept for browsers without the Reporting API.
    reported.push(`report-uri ${reportUrl}`, `report-to ${CSP_REPORT_GROUP}`)
    return `${reported.join('; ')}, ${FRAME_ANCESTORS_DIRECTIVE}`
}
