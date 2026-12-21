import * as Sentry from '@sentry/nextjs'

const RSC_CONTENT_TYPE = 'text/x-component'
const MAX_TITLE_LENGTH = 120

// Headers that name the hop that answered: CloudFront, the Lambda URL, or the app.
const ORIGIN_HEADERS = ['server', 'x-cache', 'x-amz-cf-pop', 'x-amz-cf-id', 'x-amzn-requestid', 'x-amzn-trace-id']

const isServerActionRequest = (init?: RequestInit) => new Headers(init?.headers).has('next-action')

const isRscResponse = (res: Response) =>
    Boolean(res.headers.get('content-type')?.startsWith(RSC_CONTENT_TYPE)) || res.headers.has('x-action-redirect')

const pageTitle = (body: string) =>
    body
        .match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]
        ?.trim()
        .slice(0, MAX_TITLE_LENGTH)

async function describeResponse(res: Response) {
    const body = await res
        .clone()
        .text()
        .catch(() => '')
    const origin = Object.fromEntries(
        ORIGIN_HEADERS.flatMap((name) => {
            const value = res.headers.get(name)
            return value ? [[name, value]] : []
        }),
    )
    return {
        status: res.status,
        contentType: res.headers.get('content-type'),
        redirected: res.redirected,
        responsePath: res.url ? new URL(res.url).pathname : null,
        bodyLength: body.length,
        title: pageTitle(body) ?? null,
        ...origin,
    }
}

// MANAGEMENT-APP-3K1: Next throws "An unexpected response was received from the server" for a server
// action response that is not RSC, and the error says nothing about that response. This breadcrumb does.
export function installServerActionResponseProbe(target: Pick<typeof globalThis, 'fetch'> = globalThis) {
    const originalFetch = target.fetch.bind(target)

    target.fetch = async (input, init) => {
        const res = await originalFetch(input, init)
        if (!isServerActionRequest(init) || isRscResponse(res)) return res

        // Awaited so the breadcrumb is in place before Next throws and the error is captured.
        Sentry.addBreadcrumb({
            category: 'server-action.response',
            level: 'warning',
            message: 'Server action got a response that is not RSC',
            data: await describeResponse(res),
        })
        return res
    }
}
