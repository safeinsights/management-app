import type { HocuspocusProvider } from '@hocuspocus/provider'

// Gives the editor service time to self-heal its DB pool before we retry.
export const INFRA_RETRY_DELAY_MS = 5000

// On a shared socket connect() is a no-op, and detach() leaves a CLOSE the server replays once
// auth succeeds, dropping the new connection. Resending the handshake is what onOpen does.
export async function resendHandshake(provider: HocuspocusProvider | null) {
    if (!provider || provider.isAuthenticated) return
    await provider.sendToken()
    provider.startSync()
}
