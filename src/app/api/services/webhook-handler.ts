import { timingSafeEqual } from 'crypto'
import logger from '@/lib/logger'
import { NotFoundError } from '@/lib/errors'
import { NextResponse } from 'next/server'
import { z, ZodError } from 'zod'
import { getConfigValue } from '@/server/config'
import { JobTransitionRefusedError } from '@/database/job-status-writer'

function secretsMatch(a: string, b: string): boolean {
    const bufA = Buffer.from(a)
    const bufB = Buffer.from(b)
    if (bufA.length !== bufB.length) return false
    return timingSafeEqual(bufA, bufB)
}

const codebuildWebhookSecret = () => getConfigValue('CODEBUILD_WEBHOOK_SECRET', false)

async function authenticateRequest(req: Request, expectedToken: () => Promise<string | null>): Promise<boolean> {
    const authHeader = req.headers.get('Authorization')
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
    if (!token) return false
    const expectedSecret = await expectedToken()

    return !!expectedSecret && secretsMatch(token, expectedSecret)
}

interface WebhookHandlerOptions<T extends z.ZodType> {
    route: string
    schema: T
    entityNotFoundMessage: string
    // The entity can be deleted while its build still runs, so a webhook that cannot find it is
    // expected and is not a Sentry event. The 404 still stops the build.
    entityMayBeDeleted?: boolean
    handler: (body: z.infer<T>) => Promise<void>
    // Each caller gets its own token, so one leaked token opens only that caller's routes.
    expectedToken?: () => Promise<string | null>
}

export function createWebhookHandler<T extends z.ZodType>({
    route,
    schema,
    entityNotFoundMessage,
    entityMayBeDeleted = false,
    handler,
    expectedToken = codebuildWebhookSecret,
}: WebhookHandlerOptions<T>) {
    return async function POST(req: Request) {
        if (!(await authenticateRequest(req, expectedToken))) {
            return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
        }

        let rawBody: unknown

        try {
            rawBody = await req.json()
            const body = schema.parse(rawBody)
            await handler(body)
            return new NextResponse('ok', { status: 200 })
        } catch (error) {
            if (error instanceof ZodError) {
                logger.error(`Error handling ${route} POST`, error, { route, body: rawBody ?? null })
                return NextResponse.json({ error: 'invalid-payload', issues: error.issues }, { status: 400 })
            }

            // A retry would only be refused again, and transitionJob has already logged the refusal.
            if (error instanceof JobTransitionRefusedError) {
                return new NextResponse('ok', { status: 200 })
            }

            if (error instanceof NotFoundError && entityMayBeDeleted) {
                logger.info(`${route} POST: ${error.message}`)
                return NextResponse.json({ error: entityNotFoundMessage }, { status: 404 })
            }

            if (error instanceof NotFoundError) {
                logger.error(`Error handling ${route} POST`, error, { route, body: rawBody ?? null })
                return NextResponse.json({ error: entityNotFoundMessage }, { status: 404 })
            }

            logger.error(`Error handling ${route} POST`, error, { route, body: rawBody ?? null })
            return NextResponse.json({ error: 'internal-error' }, { status: 500 })
        }
    }
}
