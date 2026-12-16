import logger from '@/lib/logger'
import { hasUnpushedMicrovmEdits, readSyncHeartbeat } from './workspaces'

// Bounded, so an IDE that stopped pushing delays Submit by seconds and never blocks it.
export const IDE_PUSH_WAIT_MS = 6_000
const POLL_MS = 250

async function waitForPushAfter(studyId: string, since: number): Promise<boolean> {
    if (!(await hasUnpushedMicrovmEdits(studyId))) return true

    const deadline = Date.now() + IDE_PUSH_WAIT_MS
    for (;;) {
        const scannedAfter = await readSyncHeartbeat(studyId)
        if (scannedAfter !== null && scannedAfter > since) return true
        if (Date.now() >= deadline) return false
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
}

/**
 * Waits for the study's running IDE to push a scan taken after `since` (unix ms), so Submit copies
 * the edits the researcher made just before clicking it. Returns whether such a push landed. On a
 * timeout or an error the submission goes on with the files the app already has.
 */
export async function awaitIdePush(studyId: string, since: number = Date.now()): Promise<boolean> {
    try {
        if (await waitForPushAfter(studyId, since)) return true
        logger.warn(`[microvm-sync study=${studyId}] no IDE push within ${IDE_PUSH_WAIT_MS} ms of Submit`)
    } catch (e) {
        logger.warn(`[microvm-sync study=${studyId}] could not wait for an IDE push before Submit:`, e)
    }
    return false
}

/**
 * Middleware for Submit and Resubmit. It must run before the study row lock, which an IDE push also
 * takes. Submit goes on without the push, so an IDE that stopped syncing cannot block it; the
 * handler returns the flag so the researcher learns the IDE can hold edits the submission lacks.
 */
export const waitForIdePush =
    <Ctx>(getStudyId: (ctx: Ctx) => string) =>
    async (ctx: Ctx) => ({ ideChangesMayBeMissing: !(await awaitIdePush(getStudyId(ctx))) })
