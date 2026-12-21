import * as Sentry from '@sentry/nextjs'

const RSC_CONTENT_TYPE = 'text/x-component'
const MAX_TITLE_LENGTH = 120
export const MAX_BODY_BYTES = 16 * 1024
export const BODY_READ_DEADLINE_MS = 2000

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

function describeHeaders(res: Response) {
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
        ...origin,
    }
}

function joinChunks(chunks: Uint8Array[], length: number) {
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
        const part = chunk.subarray(0, length - offset)
        bytes.set(part, offset)
        offset += part.length
    }
    return bytes
}

// Reads at most MAX_BODY_BYTES of a copy and stops at the deadline, so a huge page or a body that
// never ends costs neither memory nor time.
async function readBodyPrefix(res: Response) {
    const reader = res.clone().body?.getReader()
    if (!reader) return { text: '', bytesRead: 0, truncated: false }

    const chunks: Uint8Array[] = []
    let bytesRead = 0
    let isComplete = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), BODY_READ_DEADLINE_MS)
    })
    try {
        while (bytesRead < MAX_BODY_BYTES) {
            const step = await Promise.race([reader.read(), deadline])
            if (step === 'timeout') break
            if (step.done) {
                isComplete = true
                break
            }
            chunks.push(step.value)
            bytesRead += step.value.byteLength
        }
    } catch {
        // A failed read loses only the title: the header breadcrumb is already recorded.
    } finally {
        clearTimeout(timer)
        reader.cancel().catch(() => {})
    }

    const bytes = joinChunks(chunks, Math.min(bytesRead, MAX_BODY_BYTES))
    return { text: new TextDecoder().decode(bytes), bytesRead: bytes.length, truncated: !isComplete }
}

async function recordBody(res: Response) {
    const { text, bytesRead, truncated } = await readBodyPrefix(res)
    Sentry.addBreadcrumb({
        category: 'server-action.response.body',
        level: 'warning',
        message: 'Body of the server action response that is not RSC',
        data: { bytesRead, truncated, title: pageTitle(text) ?? null },
    })
}

// MANAGEMENT-APP-3K1: Next throws "An unexpected response was received from the server" for a server
// action response that is not RSC, and the error says nothing about that response. These breadcrumbs do.
export function installServerActionResponseProbe(target: Pick<typeof globalThis, 'fetch'> = globalThis) {
    const originalFetch = target.fetch.bind(target)

    target.fetch = async (input, init) => {
        const res = await originalFetch(input, init)
        if (!isServerActionRequest(init) || isRscResponse(res)) return res

        // The headers go in before Next sees the response, so the error it throws carries them. The
        // body is read in the background, because the action must never wait on the probe.
        Sentry.addBreadcrumb({
            category: 'server-action.response',
            level: 'warning',
            message: 'Server action got a response that is not RSC',
            data: describeHeaders(res),
        })
        void recordBody(res)
        return res
    }
}
