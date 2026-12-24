import { clerkMiddleware } from '@clerk/nextjs/server'
import { isClerkAPIResponseError } from '@clerk/nextjs/errors'
import { NextRequest, NextResponse } from 'next/server'
import log from '@/lib/logger'
import { Routes } from '@/lib/routes'
import { isOrgAdminPath, isResearcherPath, isSiAdminPath } from '@/lib/routes/access'
import { BOUNCE_PARAM, BOUNCE_VALUE } from '@/lib/signin-bounce'
import { safeRedirectUrl } from '@/lib/utils'
import { marshalSession } from './server/session'
import { type UserSession, BLANK_SESSION, isOrgAdmin, getLabOrg, type Org } from './lib/types'
import { setSentryFromSession } from '@/lib/sentry'
import { extractOrgSlugFromPath } from '@/lib/paths'
import { UUID_RE } from '@/lib/collaboration-documents'
import { REQUEST_PATH_HEADER } from '@/lib/request-path'
import { hasVerifiedSecondFactor } from '@/lib/second-factor'
import {
    CSP_HEADER,
    CSP_NONCE_HEADER,
    REPORTING_ENDPOINTS_HEADER,
    cspHeaderValue,
    cspReportUrl,
    generateNonce,
    isCspEnabled,
    reportingEndpointsValue,
} from '@/lib/csp'
import { env } from '@/server/config'

const ANON_ROUTES: Array<string> = [
    '/about',
    '/account/reset-password',
    '/account/signin',
    '/account/invitation',
    '/editor-demo',
    Routes.termsOfService,
    Routes.privacyNotice,
]

// Bots probe for leaked repos, secrets and backups (`/.git/HEAD`, `/.env`, `/site.tar.gz`). A 404
// before the auth check keeps them from becoming signin redirects. /dl serves user files of any name.
const PROBE_EXTENSION_RE = /\.(?:sql|bak|old|swp|tar|tgz|gz|rar|7z|php\d?|aspx?|jsp|cgi)$/i

function decodePath(pathname: string): string {
    try {
        return decodeURIComponent(pathname)
    } catch {
        return pathname
    }
}

export function isScannerProbe(rawPathname: string): boolean {
    const pathname = decodePath(rawPathname)
    if (pathname.startsWith('/dl/')) return false
    const hasDotSegment = pathname.split('/').some((seg) => seg.startsWith('.') && seg !== '.well-known')
    return hasDotSegment || PROBE_EXTENSION_RE.test(pathname)
}

// Next only makes 42-character hex action ids. Scanners for the server-action RCE (CVE-2025-55182)
// send `Next-Action: x`, also to /api paths, and Next reports each as an error (OTTER-1131, OTTER-1132).
const SERVER_ACTION_ID_RE = /^[0-9a-f]{42}$/i

export function isServerActionProbe(req: NextRequest): boolean {
    const actionId = req.headers.get('next-action')
    if (actionId === null) return false
    return !SERVER_ACTION_ID_RE.test(actionId) || req.nextUrl.pathname.startsWith('/api/')
}

function isClerkRateLimit(error: unknown): boolean {
    return isClerkAPIResponseError(error) && error.status === 429
}

function getOrgFromSlug(session: UserSession, orgSlug: string): Org | null {
    return Object.values(session.orgs).find((org) => org.slug === orgSlug) || null
}

// A server action's fetch follows a 3xx by replaying the POST, and then throws on the HTML page it gets
// back (MANAGEMENT-APP-3K1). Next's client reads `x-action-redirect` instead and loads the page itself.
function redirectTo(req: NextRequest, url: URL | NextRequest['nextUrl']): NextResponse {
    if (!req.headers.has('next-action')) return NextResponse.redirect(url)

    return new NextResponse(null, {
        status: 200,
        headers: { 'content-type': 'text/plain', 'x-action-redirect': `${url.pathname}${url.search};replace` },
    })
}

function redirectToDashboard(request: NextRequest, route: string, session: UserSession) {
    log.warn(`Blocking unauthorized ${route} route access to: `, request.url, `user: ${session.user.id}`)
    return redirectTo(request, new URL(Routes.dashboard, request.url))
}

const isMfaSetupPath = (pathname: string) =>
    pathname === Routes.accountMfa || pathname.startsWith(`${Routes.accountMfa}/`)

function refuseUnverifiedSession(req: NextRequest, clerkUserId: string | null) {
    if (req.headers.has('next-action')) {
        log.warn(`Refusing a server action without a verified second factor on ${req.nextUrl.pathname}`, clerkUserId)
    }
    return redirectTo(req, new URL(Routes.accountMfa, req.url))
}

function sanitizeRedirectParam(req: NextRequest): NextResponse | null {
    const redirectUrl = req.nextUrl.searchParams.get('redirect_url')
    if (!redirectUrl) return null

    const sanitized = safeRedirectUrl(redirectUrl, Routes.home)
    if (sanitized === redirectUrl) return null

    const cleanUrl = req.nextUrl.clone()
    if (sanitized === Routes.home) {
        cleanUrl.searchParams.delete('redirect_url')
    } else {
        cleanUrl.searchParams.set('redirect_url', sanitized)
    }
    return redirectTo(req, cleanUrl)
}

const SIGNIN_PARAM_VALIDATORS: Record<string, (value: string) => boolean> = {
    [BOUNCE_PARAM]: (v) => v === BOUNCE_VALUE,
    restart: (v) => v === 'true',
    invite_not_found: (v) => v === '1',
    error: (v) => v === 'session',
    invite_id: (v) => UUID_RE.test(v),
    mfa: (v) => v === 'verify',
}

// Next serializes every query param into the page's RSC payload, so DAST scanners report any value
// they injected as reflected XSS (SIINFOSEC-1626). Dropping invalid values keeps them out of the page.
function sanitizeSigninParams(req: NextRequest): NextResponse | null {
    if (req.nextUrl.pathname !== Routes.accountSignin) return null

    const params = req.nextUrl.searchParams
    const invalid = Object.entries(SIGNIN_PARAM_VALIDATORS)
        .filter(([param, isValid]) => params.has(param) && !params.getAll(param).every(isValid))
        .map(([param]) => param)
    if (!invalid.length) return null

    const cleanUrl = req.nextUrl.clone()
    invalid.forEach((param) => cleanUrl.searchParams.delete(param))
    return redirectTo(req, cleanUrl)
}

// Every document-rendering path goes through here rather than NextResponse.next() directly, so no
// branch can miss the nonce or the request path.
export function continueWithNonce(req: NextRequest): NextResponse {
    const headers = new Headers(req.headers)
    // set, not append: a client-supplied value must never reach the key gate.
    headers.set(REQUEST_PATH_HEADER, req.nextUrl.pathname + req.nextUrl.search)

    if (!isCspEnabled(env.NODE_ENV)) return NextResponse.next({ request: { headers } })

    const nonce = generateNonce()
    const reportUrl = cspReportUrl(env.NEXT_PUBLIC_SENTRY_DSN || env.SENTRY_DSN, env)
    const policy = cspHeaderValue(nonce, reportUrl)

    // Do not collapse these two. Next learns the nonce only by parsing a `content-security-policy`
    // request header; x-csp-nonce is how our own server components read the raw value.
    headers.set(CSP_NONCE_HEADER, nonce)
    headers.set('content-security-policy', policy)

    const res = NextResponse.next({ request: { headers } })
    res.headers.set(CSP_HEADER, policy)
    if (reportUrl) res.headers.set(REPORTING_ENDPOINTS_HEADER, reportingEndpointsValue(reportUrl))
    return res
}

export const proxy = clerkMiddleware(async (auth, req) => {
    const pathname = req.nextUrl.pathname

    if (isScannerProbe(pathname) || isServerActionProbe(req)) return new NextResponse(null, { status: 404 })

    const redirectSanitized = sanitizeRedirectParam(req)
    if (redirectSanitized) return redirectSanitized

    const signinSanitized = sanitizeSigninParams(req)
    if (signinSanitized) return signinSanitized

    const { userId: clerkUserId, sessionClaims, factorVerificationAge } = await auth()

    const isAnonRoute = ANON_ROUTES.some((r) => pathname.startsWith(r))

    let session: UserSession | null = null
    try {
        session = await marshalSession(clerkUserId, sessionClaims)
    } catch (error) {
        if (isClerkRateLimit(error)) {
            // The page builds the session again and reports the failure once; retrying now only
            // spends another call against the limit (OTTER-1007).
            log.info('Clerk rate-limited the session marshal: %O', error)
        } else {
            log.error('Failed to marshal session:', error)
            // marshalSession only throws for a user Clerk still considers authenticated, so stale
            // metadata is recoverable: regenerate rather than bouncing them to signin.
            try {
                session = await marshalSession(clerkUserId, sessionClaims, { forceUpdate: true })
            } catch (retryError) {
                log.error('Failed to marshal session after forced metadata re-sync:', retryError)
                // session stays null; the branch below falls back to BLANK_SESSION
            }
        }
    }

    if (session) {
        setSentryFromSession(session)
    } else {
        if (isAnonRoute) {
            return continueWithNonce(req)
        }
        if (clerkUserId) {
            session = BLANK_SESSION
        } else {
            const signInUrl = new URL(Routes.accountSignin, req.url)
            const intended = safeRedirectUrl(pathname + req.nextUrl.search, Routes.home)
            signInUrl.searchParams.set('redirect_url', intended)
            // This branch is the only place that refuses a session, so the mark tells the signin page
            // that the server said no. Without it the page can only infer that from its own client
            // state, which is exactly the state that goes stale and stranded the prompt (OTTER-745).
            signInUrl.searchParams.set(BOUNCE_PARAM, BOUNCE_VALUE)
            // Expired sessions and unknown paths land here; neither is a fault.
            log.info('attempted to load %s while not logged in, redirecting to %s', pathname, signInUrl.toString())
            return redirectTo(req, signInUrl)
        }
    }

    // Signing in and accepting an invite run before the user has a second factor to verify.
    if (!isAnonRoute && !isMfaSetupPath(pathname) && !hasVerifiedSecondFactor(factorVerificationAge)) {
        return refuseUnverifiedSession(req, clerkUserId)
    }

    const currentOrgSlug = extractOrgSlugFromPath(pathname)
    const currentOrg = currentOrgSlug ? getOrgFromSlug(session, currentOrgSlug) : null

    const isAdmin = currentOrg ? isOrgAdmin(currentOrg) : false

    if (isSiAdminPath(pathname) && !session.user.isSiAdmin) {
        return redirectToDashboard(req, 'si admin', session)
    }

    if (isResearcherPath(pathname) && !getLabOrg(session)) {
        return redirectToDashboard(req, 'researcher', session)
    }

    // Membership hangs off extractOrgSlugFromPath, which is what tells `/acme/...` apart from
    // `/dashboard`: any `/:orgSlug/...` pattern matches both.
    if (currentOrgSlug) {
        if (!session.orgs[currentOrgSlug] && !session.user.isSiAdmin) {
            return redirectToDashboard(req, 'org-member', session)
        }

        if (isOrgAdminPath(pathname) && !isAdmin && !session.user.isSiAdmin) {
            return redirectToDashboard(req, 'org-admin', session)
        }
    }

    return continueWithNonce(req)
})

export const config = {
    matcher: [
        '/(admin|dl|reviewer|researcher|organization)(.*)',
        // Excludes api requests: the api access wrapper hits the DB and middleware has no full
        // node env. robots.txt is exempt by exact path: ANON_ROUTES only covers signed-out requests,
        // and the org guard would read it as an org slug and redirect signed-in non-members.
        // The tunnel routes carry an org token, not a session. They are exempt by exact path, so no
        // page under an org slug that starts the same way loses its session check.
        '/((?!_next|api|tunnel/(?:keys|peer-key|relay-session|status|consumed)$|robots\\.txt$|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
        // The app posts no server action to /api, so only a probe sends one there.
        { source: '/api/:path*', has: [{ type: 'header', key: 'next-action' }] },
    ],
}
