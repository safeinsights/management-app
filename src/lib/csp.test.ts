import { describe, it, expect } from 'vitest'
import {
    CSP_HEADER,
    STATIC_CSP_DIRECTIVES,
    cspHeaderValue,
    cspReportUrl,
    generateNonce,
    reportingEndpointsValue,
} from './csp'

describe('csp', () => {
    it('generates a distinct nonce each call', () => {
        const nonces = new Set(Array.from({ length: 50 }, generateNonce))

        expect(nonces.size).toBe(50)
    })

    it('generates base64 nonces with at least 128 bits of entropy', () => {
        const nonce = generateNonce()

        expect(nonce).toMatch(/^[A-Za-z0-9+/]+={0,2}$/)
        expect(atob(nonce)).toHaveLength(16)
    })

    it('binds script-src to the supplied nonce', () => {
        expect(cspHeaderValue('abc123')).toContain("script-src 'nonce-abc123'")
    })

    it('allows the blob worker that Clerk session polling uses', () => {
        expect(cspHeaderValue('abc123')).toContain("worker-src 'self' blob:")
    })

    it('forbids plugin embeds', () => {
        expect(cspHeaderValue('abc123')).toContain("object-src 'none'")
    })

    it('derives the Sentry security endpoint from the DSN and tags it with the deployment', () => {
        const env = { ENVIRONMENT_ID: 'staging', RELEASE_SHA: 'a6ac032' }
        expect(cspReportUrl('https://key123@o484030.ingest.us.sentry.io/450700', env)).toBe(
            'https://o484030.ingest.us.sentry.io/api/450700/security/?sentry_key=key123&sentry_environment=staging&sentry_release=a6ac032',
        )
    })

    it('tags reports with the fallback deployment outside a deployed environment', () => {
        const url = new URL(cspReportUrl('https://key123@o484030.ingest.us.sentry.io/450700', {})!)
        expect(url.searchParams.get('sentry_environment')).toBe('development')
        expect(url.searchParams.get('sentry_release')).toBe('unknown')
    })

    it('yields no report url for a missing or malformed DSN', () => {
        expect(cspReportUrl('')).toBeUndefined()
        expect(cspReportUrl('not-a-dsn')).toBeUndefined()
        expect(cspReportUrl('https://o484030.ingest.us.sentry.io/450700')).toBeUndefined()
    })

    it('appends report directives only when given a destination', () => {
        expect(cspHeaderValue('abc123', 'https://r.example/csp')).toContain(
            'report-uri https://r.example/csp; report-to csp-report',
        )
        expect(cspHeaderValue('abc123')).not.toContain('report')
    })

    // OTTER-1186: a blocked frame is the clickjacking defence working, not a fault to report.
    it('enforces frame-ancestors in a second policy that sends no reports', () => {
        const policies = cspHeaderValue('abc123', 'https://r.example/csp').split(', ')

        expect(policies).toHaveLength(2)
        expect(policies[0]).toContain('report-uri')
        expect(policies[0]).not.toContain('frame-ancestors')
        expect(policies[1]).toBe("frame-ancestors 'none'")
    })

    it('names the report endpoint the policy refers to', () => {
        expect(reportingEndpointsValue('https://r.example/csp')).toBe('csp-report="https://r.example/csp"')
    })

    it('enforces the policy', () => {
        expect(CSP_HEADER).toBe('Content-Security-Policy')
    })

    // Next keeps only the proxy's header on pages, so losing these would drop clickjacking protection.
    it('repeats the static directives that the proxy header replaces', () => {
        for (const directive of STATIC_CSP_DIRECTIVES) {
            expect(cspHeaderValue('abc123')).toContain(directive)
        }
    })
})
