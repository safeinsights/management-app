// Sentry client init: https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from '@sentry/nextjs'
import type { ErrorEvent, EventHint } from '@sentry/nextjs'
import { scrubSentryEvent, sentryMessageOptions, sentryScrubOptions } from '@/lib/sentry'
import { sentryDeployOptionsFromDocument } from '@/lib/sentry-deploy'
import { installServerActionResponseProbe } from '@/lib/server-action-response-probe'
import { z } from 'zod'

// Leaving the page aborts its in-flight requests, and their rejections reach our error handlers
// after pagehide. Registered here so it runs before any other pagehide listener.
let isPageUnloading = false
window.addEventListener('pagehide', () => (isPageUnloading = true))
window.addEventListener('pageshow', () => (isPageUnloading = false))

// Chrome, Safari and Firefox wording; Sentry appends " (<host>)".
const NETWORK_FAILURE = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.)( \(.*\))?$/

const isUnloadNetworkFailure = (error: unknown) =>
    isPageUnloading && error instanceof TypeError && NETWORK_FAILURE.test(error.message)

const beforeSend = (event: ErrorEvent, hint: EventHint) =>
    isUnloadNetworkFailure(hint.originalException) ? null : scrubSentryEvent(event, hint)

Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN || '',

    ...sentryScrubOptions,
    ...sentryMessageOptions,

    beforeSend,

    tracesSampleRate: 1,

    debug: false,

    enabled: Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN),

    ...sentryDeployOptionsFromDocument(),
})

installServerActionResponseProbe()

// Zod probes `new Function` to pick its JIT, which the CSP reports as an eval violation (OTTER-679).
z.config({ jitless: true })

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart
