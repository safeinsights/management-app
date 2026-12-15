import type { HocuspocusProvider } from '@hocuspocus/provider'

// For a provider on the shared socket, created in an effect. Strict Mode's throwaway provider would
// otherwise send a CLOSE before the kept one authenticates, and the server replays that CLOSE right
// after the Auth and shuts the room. Returns the cancel for the effect cleanup.
export function attachNextTick(provider: HocuspocusProvider) {
    const timer = setTimeout(() => provider.attach())
    return () => clearTimeout(timer)
}
