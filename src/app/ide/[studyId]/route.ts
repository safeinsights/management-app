import { NextResponse } from 'next/server'
import { errorToString, isActionError } from '@/lib/errors'
import { ensureWorkspaceAction, getWorkspaceLaunchStatusAction } from '@/server/actions/workspaces.actions'
import { READY_WAIT_MS } from '@/server/microvm/workspaces'

// The Launch IDE button opens this in a new tab during the click, so no popup blocker stands in the
// way and the study page shows no progress modal: this tab waits for the MicroVM, then becomes the
// IDE. The actions carry the same study access checks as the button's own launch path.
// Counted from the start of the request, launch included, so the failure page always comes back
// before the Lambda's 30 s timeout cuts the request off.
const READY_DEADLINE_MS = 25_000
const POLL_MS = 1_000

// A GET that opens a round job and starts a paid MicroVM. Next checks Origin only on server-action
// POSTs, and the session cookie is Lax, so it goes with any top-level cross-site navigation: only a
// tab the app opened itself (same-origin) or one the user typed or bookmarked (none) may launch.
const ALLOWED_FETCH_SITES = ['same-origin', 'none']

const failurePage = (message: string, status = 503) =>
    new NextResponse(
        `<!doctype html><html><head><meta charset="utf-8"><title>SafeInsights IDE</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 4rem auto; padding: 0 1rem">
<h1 style="font-size: 1.25rem">The IDE could not start</h1>
<p>${message.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p>
<p>Reload this page to try again, or contact SafeInsights support.</p>
</body></html>`,
        { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
    )

export async function GET(req: Request, { params }: { params: Promise<{ studyId: string }> }) {
    const deadline = Date.now() + READY_DEADLINE_MS
    if (!ALLOWED_FETCH_SITES.includes(req.headers.get('sec-fetch-site') ?? '')) {
        return failurePage('Open the IDE from the study page in SafeInsights.', 403)
    }
    const { studyId } = await params

    const ensured = await ensureWorkspaceAction({ studyId })
    if (isActionError(ensured)) return failurePage(errorToString(ensured.error))

    for (;;) {
        const waitMs = Math.min(READY_WAIT_MS, Math.max(0, deadline - Date.now()))
        const status = await getWorkspaceLaunchStatusAction({ studyId, waitMs })
        if (isActionError(status)) return failurePage(errorToString(status.error))
        if (status.url) return NextResponse.redirect(status.url)
        if (status.failed) return failurePage(status.reason || 'The IDE failed to start.')
        if (Date.now() + POLL_MS >= deadline) return failurePage('The IDE is still starting.')
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
}
