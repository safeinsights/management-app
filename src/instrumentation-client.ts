// Sentry client init: https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from '@sentry/nextjs'
import { sentryMessageOptions, sentryScrubOptions } from '@/lib/sentry'
import { sentryDeployOptionsFromDocument } from '@/lib/sentry-deploy'
import { installServerActionResponseProbe } from '@/lib/server-action-response-probe'
import { z } from 'zod'

Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN || '',

    ...sentryScrubOptions,
    ...sentryMessageOptions,

    tracesSampleRate: 1,

    debug: false,

    enabled: Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN),

    ...sentryDeployOptionsFromDocument(),
})

installServerActionResponseProbe()

// Zod probes `new Function` to pick its JIT, which the CSP reports as an eval violation (OTTER-679).
z.config({ jitless: true })

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart
