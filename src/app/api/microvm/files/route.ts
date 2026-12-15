import { z } from 'zod'
import { NextResponse } from 'next/server'
import { canResearcherChangeCodeFiles } from '@/lib/study-screen'
import { applyMicrovmFileSync, verifySyncToken } from '@/server/microvm/workspaces'
import { currentDb } from '@/server/request-context'
import { studyCodeStateFor } from '@/server/study-code-gate'
import logger from '@/lib/logger'

// Pushed by a research IDE MicroVM as the researcher edits, since the MicroVM has no storage the app
// can read. The bearer token is the one the MicroVM was launched with.
const schema = z.object({
    studyId: z.string().uuid(),
    files: z.array(z.object({ path: z.string(), content: z.string(), mtime: z.number() })),
    deleted: z.array(z.string()),
})

export async function POST(req: Request) {
    const token = req.headers.get('authorization')?.replace(/^Bearer /, '')
    if (!token) return new NextResponse('Unauthorized', { status: 401 })

    const parsed = schema.safeParse(await req.json())
    if (!parsed.success) return new NextResponse('Bad request', { status: 400 })
    const { studyId } = parsed.data

    if (!(await verifySyncToken(studyId, token))) {
        logger.warn(`[microvm-sync study=${studyId}] rejected sync with an unknown token`)
        return new NextResponse('Unauthorized', { status: 401 })
    }

    // A MicroVM stays live for hours after Submit. Refused, its edits stay in the MicroVM, which
    // pushes them again on its next sync, so they land if a change request reopens the round.
    const state = await studyCodeStateFor(currentDb(), studyId)
    if (!state || !canResearcherChangeCodeFiles(state)) {
        return new NextResponse('The code round is closed', { status: 409 })
    }

    await applyMicrovmFileSync(parsed.data, token)
    return new NextResponse(null, { status: 204 })
}
