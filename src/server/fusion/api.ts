import { NextResponse } from 'next/server'
import { z, ZodError } from 'zod'
import logger from '@/lib/logger'
import type { Org } from '@/schema/org'
import { localStorageContext } from '@/server/request-context'
import { FusionTokenError, orgFromFusionAuthToken } from './auth'

export class TunnelRefusedError extends Error {
    constructor(
        readonly status: 400 | 403 | 409,
        message: string,
    ) {
        super(message)
    }
}

type TunnelRequest = { req: Request; org: Org; publicKeyPem: string }

// Relay tokens pass through these routes, so nothing on the way may keep a response.
const NO_STORE = { 'Cache-Control': 'no-store' }

export const tunnelJson = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE })
export const tunnelEmpty = () => new NextResponse(null, { status: 204, headers: NO_STORE })

export const parseQuery = <T extends z.ZodType>(req: Request, schema: T): z.infer<T> =>
    schema.parse(Object.fromEntries(new URL(req.url).searchParams))

export async function parseBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
    const body = await req.json().catch(() => {
        throw new TunnelRefusedError(400, 'body is not JSON')
    })
    return schema.parse(body)
}

function errorResponse(route: string, error: unknown) {
    if (error instanceof FusionTokenError) {
        logger.info('fusion.unauthorized', route, error.message)
        return tunnelJson({ error: 'Invalid or expired token' }, 401)
    }
    if (error instanceof ZodError) return tunnelJson({ error: 'invalid-payload', issues: error.issues }, 400)
    if (error instanceof TunnelRefusedError) {
        logger.info('fusion.refused', route, error.status, error.message)
        return tunnelJson({ error: error.message }, error.status)
    }
    logger.error(`Error handling ${route}`, error)
    return tunnelJson({ error: 'internal-error' }, 500)
}

export const wrapTunnelRoute =
    (route: string, handler: (request: TunnelRequest) => Promise<Response>) =>
    async (req: Request): Promise<Response> => {
        try {
            const { org, publicKeyPem } = await orgFromFusionAuthToken(req.headers.get('authorization'))
            return await localStorageContext.run({ org }, () => handler({ req, org, publicKeyPem }))
        } catch (error) {
            return errorResponse(route, error)
        }
    }
