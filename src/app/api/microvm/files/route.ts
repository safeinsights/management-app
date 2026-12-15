import { z } from 'zod'
import { NextResponse } from 'next/server'
import { canResearcherChangeCodeFiles } from '@/lib/study-screen'
import { applyMicrovmFileSync, studyPayload, verifySyncToken } from '@/server/microvm/workspaces'
import { currentDb, withTransaction } from '@/server/request-context'
import { lockStudyRow, studyCodeStateFor } from '@/server/study-code-gate'
import logger from '@/lib/logger'

// Pushed by a research IDE MicroVM on every scan, empty or not, since the MicroVM has no storage the
// app can read. The bearer token is the one the MicroVM was launched with.
const schema = z.object({
    studyId: z.string().uuid(),
    files: z.array(z.object({ path: z.string(), content: z.string(), mtime: z.number() })),
    deleted: z.array(z.string()),
    scannedAt: z.number().optional(),
    // The MicroVM's clock when it sent the push. A MicroVM restored from a snapshot can start with a
    // wrong clock, so scannedAt is moved onto the app's clock by the difference.
    sentAt: z.number().optional(),
})

const unauthorized = () => new NextResponse('Unauthorized', { status: 401 })

const bearerToken = (req: Request) => req.headers.get('authorization')?.replace(/^Bearer /, '') || null

async function authorized(studyId: string, token: string | null) {
    if (token && (await verifySyncToken(studyId, token))) return true
    logger.warn(`[microvm-sync study=${studyId}] rejected a call with a missing or unknown token`)
    return false
}

// The MicroVM pulls the study's files when the app changed them, such as after an upload.
export async function GET(req: Request) {
    const studyId = z.string().uuid().safeParse(new URL(req.url).searchParams.get('studyId'))
    if (!studyId.success) return new NextResponse('Bad request', { status: 400 })
    if (!(await authorized(studyId.data, bearerToken(req)))) return unauthorized()

    return NextResponse.json(await studyPayload(studyId.data))
}

export async function POST(req: Request) {
    const receivedAt = Date.now()
    const token = bearerToken(req)
    if (!token) return unauthorized()

    const parsed = schema.safeParse(await req.json())
    if (!parsed.success) return new NextResponse('Bad request', { status: 400 })
    const { studyId, sentAt, ...push } = parsed.data
    if (!(await authorized(studyId, token))) return unauthorized()
    const scannedAt =
        push.scannedAt !== undefined && sentAt !== undefined ? push.scannedAt + (receivedAt - sentAt) : push.scannedAt

    // Under the study row lock that Submit takes, so a push that arrives mid-submission waits, then
    // finds the round closed instead of changing files after Submit copied them.
    return withTransaction(currentDb(), async (trx) => {
        await lockStudyRow(trx, studyId)
        // A MicroVM stays live for hours after Submit. Refused, its edits stay in the MicroVM, which
        // pushes them again on its next sync, so they land if a change request reopens the round.
        const state = await studyCodeStateFor(trx, studyId)
        if (!state || !canResearcherChangeCodeFiles(state)) {
            return new NextResponse('The code round is closed', { status: 409 })
        }

        const result = await applyMicrovmFileSync({ ...push, studyId, scannedAt }, token)
        if (result.applied) return new NextResponse(null, { status: 204 })
        if (result.reason === 'unauthorized') return unauthorized()
        return NextResponse.json({ error: result.error }, { status: 413 })
    })
}
