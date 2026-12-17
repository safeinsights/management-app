import { describe, it, expect } from '@/tests/unit.helpers'
import * as Sentry from '@sentry/nextjs'
import logger from './logger'
import { sentryMessageOptions, sentryScrubOptions } from './sentry'

// Its own file: a second Sentry.init in one process does not take over the logger's captures.
describe('logger through the real Sentry SDK', () => {
    // OTTER-1084: with Sentry 11's default stack trace, a logger message became an exception titled "fn".
    it('sends a warning as a message titled with its text, not as a synthetic exception', async () => {
        const sent: string[] = []
        Sentry.init({
            ...sentryScrubOptions,
            ...sentryMessageOptions,
            dsn: 'https://k@o0.ingest.sentry.io/0',
            transport: () =>
                Sentry.createTransport({ recordDroppedEvent: () => {} }, async (request) => {
                    sent.push(String(request.body))
                    return {}
                }),
        })

        logger.warn('workspace 42 needs attention')
        await Sentry.flush()

        const line = sent.flatMap((body) => body.split('\n')).find((l) => l.includes('"workspace 42'))
        const event = JSON.parse(line ?? '{}')
        expect(event.message).toBe('workspace 42 needs attention')
        expect(event.level).toBe('warning')
        expect(event.exception).toBeUndefined()
    })
})
