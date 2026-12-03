import 'dotenv/config' // must precede other imports, matching Next.js
import { beforeAll, beforeEach, afterEach, afterAll, vi, Mock, expect } from 'vitest'
import { testTransaction } from 'pg-transactional-tests'
import { localStorageContext } from '@/server/request-context'
import { ClerkProvider, useAuth, useClerk, useUser } from '@clerk/nextjs'
import { installFakeClerkOrgs } from './unit/clerk-orgs'
import { mockSignIn } from './unit/clerk'
import { cleanup, configure } from '@testing-library/react'

import type { TestingLibraryMatchers } from '@testing-library/jest-dom/matchers'
import * as matchers from '@testing-library/jest-dom/matchers'

declare module 'vitest' {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface Matchers<R, T> extends TestingLibraryMatchers<T, R> {}
}

expect.extend(matchers)

// Many waits sit on a real server action and DB write, which can pass 1 s on a busy CI shard. Kept
// under Vitest's 5 s test timeout so a stuck wait still fails with Testing Library's DOM output.
configure({ asyncUtilTimeout: 3000 })

// `after()` callbacks must be awaited before the test transaction rolls back, or they outlive
// it and cause speed-dependent FK violations (passing locally, failing on slow CI).
const mockState = vi.hoisted(() => {
    const headers = new Map()
    const pendingDeferredCallbacks: Promise<unknown>[] = []
    let runWithLocalStorage: ((cb: () => void) => void) | undefined

    return {
        headers,
        pendingDeferredCallbacks,
        setRunWithLocalStorage(run: (cb: () => void) => void) {
            runWithLocalStorage = run
        },
        runDeferredTestCallback(cb: () => void | Promise<void>) {
            if (!runWithLocalStorage) throw new Error('Test local storage context is not initialized')

            runWithLocalStorage(() => {
                const result = cb()
                if (result && typeof (result as Promise<unknown>).then === 'function') {
                    pendingDeferredCallbacks.push(result as Promise<unknown>)
                }
            })
        },
    }
})

// Like Next's after(), the callback keeps the caller's store, which withTransaction() settles back to root.
mockState.setRunWithLocalStorage((cb) => {
    localStorageContext.run(localStorageContext.getStore() ?? {}, cb)
})

// Deferred side effects must land before a test continues, e.g. a deferred CODE-SCANNED insert
// must commit before the next status change, or the time-ordered v7 ids invert.
// A draining callback can queue more, so drain until empty. Relies on the mock pushing synchronously.
export async function flushDeferred() {
    let pass = 0
    for (; pass < 20 && mockState.pendingDeferredCallbacks.length; pass++) {
        const toRun = mockState.pendingDeferredCallbacks.slice()
        mockState.pendingDeferredCallbacks.length = 0
        await Promise.allSettled(toRun)
    }
    if (mockState.pendingDeferredCallbacks.length) {
        throw new Error(
            `Deferred callbacks still queued after ${pass} drain passes; one of them re-queues without settling.`,
        )
    }
}

declare global {
    var __flushDeferred: typeof flushDeferred
}

// tests/unit/next.ts reaches this through the global: importing the setup file from there re-runs it
// after vi.resetModules, with an empty queue and its hooks registered twice.
globalThis.__flushDeferred = flushDeferred

// Vitest hoists vi.mock above imports, so factory-referenced values must come from vi.hoisted.

const postHogMock = vi.hoisted(() => ({ captureImmediate: vi.fn() }))

// A token makes server captures run, and the mock keeps them off the network, whatever .env holds.
process.env.POSTHOG_PROJECT_TOKEN = 'phc_unit_test'
vi.mock('posthog-node', () => {
    class PostHog {
        private errorListeners: ((error: unknown) => void)[] = []

        on(event: string, listener: (error: unknown) => void) {
            if (event === 'error') this.errorListeners.push(listener)
            return () => {
                this.errorListeners = this.errorListeners.filter((other) => other !== listener)
            }
        }

        emitError(error: unknown) {
            this.errorListeners.forEach((listener) => listener(error))
        }
    }
    Object.assign(PostHog.prototype, { captureImmediate: postHogMock.captureImmediate })
    return { PostHog }
})

// eslint-disable-next-line @typescript-eslint/no-require-imports
vi.mock('next/router', () => require('next-router-mock'))
vi.mock('next/server', async (importOriginal) => ({
    ...(await importOriginal()),
    after: mockState.runDeferredTestCallback,
    // The real one throws outside a request scope, so server layouts could not be called in a test.
    connection: async () => {},
}))

// https://github.com/scottrippey/next-router-mock/issues/67#issuecomment-1564906960
vi.mock('next/navigation', async (importOriginal) => {
    const { unstable_rethrow } = await importOriginal<typeof import('next/navigation')>()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mockRouter = require('next-router-mock')
    const useRouter = mockRouter.useRouter
    // next-router-mock models the pages router, so it has no app-router refresh(). Production code
    // pairs push() with refresh() wherever the destination resolves to the same URL, and without
    // this those paths throw inside the component under test.
    if (typeof mockRouter.memoryRouter.refresh !== 'function') {
        mockRouter.memoryRouter.refresh = vi.fn()
    }

    return {
        ...mockRouter,
        // Real, so code that lets Next.js control-flow errors through keeps doing so in tests.
        unstable_rethrow,
        notFound: vi.fn(),
        RedirectType: { push: 'push', replace: 'replace' },
        redirect: vi.fn().mockImplementation((url: string) => {
            mockRouter.memoryRouter.setCurrentUrl(url)
        }),
        usePathname: () => {
            const router = useRouter()
            return router.asPath.split('?')[0]
        },
        useParams: vi.fn(() => ({})),
        useSearchParams: () => {
            const router = useRouter()
            const path = router.query
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            return new URLSearchParams(path as any)
        },
    }
})
vi.mock('next/cache')
vi.mock('next/font/google', () => ({
    Open_Sans: () => ({ className: '' }),
}))
vi.mock('next/headers', async () => ({ headers: async () => mockState.headers }))

// Configured via mockClerkSession() in tests/unit/clerk.ts
vi.mock('@clerk/nextjs')
vi.mock('@clerk/nextjs/server')

// A session read an action started but the test never awaited (a reconnect status check, say).
const inFlightSessionReads = vi.hoisted(() => new Set<Promise<unknown>>())

// Mutations only; read functions stay real.
vi.mock('@/server/clerk', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/server/clerk')>()
    return {
        ...actual,
        updateClerkUserName: vi.fn(),
        updateClerkUserMetadata: vi.fn(),
        sessionFromClerk: (...args: Parameters<typeof actual.sessionFromClerk>) => {
            const read = actual.sessionFromClerk(...args)
            inFlightSessionReads.add(read)
            read.finally(() => inFlightSessionReads.delete(read)).catch(() => undefined)
            return read
        },
    }
})

// Coder's network calls, real until stubCoder() stubs them for a test.
vi.mock('@/server/coder', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/server/coder')>()
    return {
        ...actual,
        createUserAndWorkspace: vi.fn(actual.createUserAndWorkspace),
        getCoderWorkspaceLaunchStatus: vi.fn(actual.getCoderWorkspaceLaunchStatus),
    }
})

// Coder is off in every unit test, wherever it runs, until stubCoder() turns it on for one test through this env var.
vi.mock('@/server/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/server/config')>()
    return {
        ...actual,
        get CODER_DISABLED() {
            return process.env.UNIT_CODER_STUBBED !== 't'
        },
    }
})

vi.mock('@mantine/notifications', () => ({
    notifications: {
        show: vi.fn(),
        hide: vi.fn(),
        // Paired with `show` by showToast and showSystemNotification, so a spied run has to answer it too.
        update: vi.fn(),
    },
    notificationsStore: { getState: vi.fn(() => ({ notifications: [], queue: [] })) },
    showNotification: vi.fn(),
    Notifications: () => null,
}))

// Stubs the Hocuspocus client so unit tests open no real websockets.
vi.mock('@hocuspocus/provider', async () => {
    const Y = await import('yjs')
    const websocketCtorSpy = vi.fn()
    const websocketInstances: FakeHocuspocusProviderWebsocket[] = []
    class FakeHocuspocusProviderWebsocket {
        providerMap = new Map()
        // Already connected so the editor renders without each test wiring up a status sequence.
        status: 'connecting' | 'connected' | 'disconnected' = 'connected'
        _observers = new Map<string, Set<(...args: unknown[]) => void>>()
        destroy = vi.fn()
        attach = vi.fn()
        detach = vi.fn()
        on(event: string, fn: (...args: unknown[]) => void) {
            if (!this._observers.has(event)) this._observers.set(event, new Set())
            this._observers.get(event)!.add(fn)
        }
        off(event: string, fn: (...args: unknown[]) => void) {
            this._observers.get(event)?.delete(fn)
        }
        __emit(event: string, ...args: unknown[]) {
            this._observers.get(event)?.forEach((fn) => fn(...args))
        }
        constructor(...args: unknown[]) {
            websocketCtorSpy(...args)
            websocketInstances.push(this)
        }
        static __ctor = websocketCtorSpy
        static __instances = websocketInstances
    }
    class FakeAwareness {
        clientID = 1
        states = new Map<number, Record<string, unknown>>()
        meta = new Map()
        _localState: Record<string, unknown> | null = null
        _observers = new Map<string, Set<(...args: unknown[]) => void>>()
        getStates() {
            return this.states
        }
        getLocalState() {
            return this._localState
        }
        setLocalState(state: Record<string, unknown> | null) {
            this._localState = state
            if (state) this.states.set(this.clientID, state)
            else this.states.delete(this.clientID)
            this._emit('change', [{ added: [], updated: [this.clientID], removed: [] }, 'local'])
            this._emit('update', [{ added: [], updated: [this.clientID], removed: [] }, 'local'])
        }
        setLocalStateField(field: string, value: unknown) {
            this.setLocalState({ ...(this._localState ?? {}), [field]: value })
        }
        on(event: string, fn: (...args: unknown[]) => void) {
            if (!this._observers.has(event)) this._observers.set(event, new Set())
            this._observers.get(event)!.add(fn)
        }
        off(event: string, fn: (...args: unknown[]) => void) {
            this._observers.get(event)?.delete(fn)
        }
        _emit(event: string, args: unknown[]) {
            this._observers.get(event)?.forEach((fn) => fn(...args))
        }
        destroy() {}
    }
    const providerCtorSpy = vi.fn()
    const providerInstances: FakeHocuspocusProvider[] = []
    class FakeHocuspocusProvider {
        document: InstanceType<typeof Y.Doc>
        awareness = new FakeAwareness()
        isSynced = false
        isAuthenticated = false
        unsyncedChanges = 0
        configuration: { name?: string } = {}
        _observers = new Map<string, Set<(...args: unknown[]) => void>>()
        attach = vi.fn()
        detach = vi.fn()
        destroy = vi.fn()
        disconnect = vi.fn()
        connect = vi.fn()
        send = vi.fn()
        sendToken = vi.fn()
        startSync = vi.fn()
        sendStateless = vi.fn()
        on(event: string, fn: (...args: unknown[]) => void) {
            if (!this._observers.has(event)) this._observers.set(event, new Set())
            this._observers.get(event)!.add(fn)
        }
        off(event: string, fn: (...args: unknown[]) => void) {
            this._observers.get(event)?.delete(fn)
        }
        // Test helper, matching the websocket fake above: a real emitter rather than a no-op spy,
        // because the provider's own lifecycle events are the only way a test can move a surface's
        // save status off idle. Nothing emits on its own, so a test that ignores this sees the same
        // inert provider as before.
        __emit(event: string, ...args: unknown[]) {
            this._observers.get(event)?.forEach((fn) => fn(...args))
        }
        // One autosave round trip. The sync has to land before the edit, or the status hook reads
        // the settle as the initial document load rather than a save.
        __simulateSave() {
            if (!this.isSynced) {
                this.isSynced = true
                this.__emit('synced')
            }
            this.unsyncedChanges = 1
            this.__emit('unsyncedChanges')
            this.unsyncedChanges = 0
            this.__emit('unsyncedChanges')
        }
        constructor(opts?: { document?: InstanceType<typeof Y.Doc>; name?: string }) {
            this.document = opts?.document ?? new Y.Doc()
            this.configuration = { name: opts?.name }
            providerCtorSpy(opts)
            providerInstances.push(this)
        }
        static __ctor = providerCtorSpy
        static __instances = providerInstances
    }
    return {
        HocuspocusProviderWebsocket: FakeHocuspocusProviderWebsocket,
        HocuspocusProvider: FakeHocuspocusProvider,
        WebSocketStatus: {
            Connecting: 'connecting',
            Connected: 'connected',
            Disconnected: 'disconnected',
        },
    }
})

// Instant sleep keeps deferred simulation callbacks inside the test transaction instead of
// firing real 1s/30s timers.
vi.mock('@/lib/utils', async (importOriginal) => ({
    ...(await importOriginal()),
    sleep: vi.fn().mockResolvedValue(undefined),
}))

beforeAll(async () => {
    // Defense in depth: prevents real API calls should the Clerk mocks fail.
    delete process.env.CLERK_SECRET_KEY
    delete process.env.CLERK_PUBLISHABLE_KEY
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY

    testTransaction.start()
})

beforeEach(async () => {
    testTransaction.start()
    installFakeClerkOrgs()
    ;(useClerk as Mock).mockImplementation(() => ({
        signOut: vi.fn(),
        openUserProfile: vi.fn(),
    }))
    ;(useAuth as Mock).mockReturnValue({ userId: null, isLoaded: true })
    ;(useUser as Mock).mockReturnValue({ user: null, isLoaded: false, isSignedIn: false })
    ;(ClerkProvider as Mock).mockImplementation(({ children }: { children: React.ReactNode }) => {
        return children
    })
    mockSignIn()
})

// Runs even when the teardown check or the rollback throws, so the next test cannot inherit a
// stale client or provider.
const resetTestEnvironment = async () => {
    const { __resetSharedYjsWebsocketForTests } = await import('@/lib/realtime/yjs-websocket-context')
    __resetSharedYjsWebsocketForTests()
    // `__instances` is module-scoped, so a helper asking for "this test's provider" would otherwise
    // get the newest in the file. Guarded: a file may swap in its own fake that has none.
    const { HocuspocusProvider } = await import('@hocuspocus/provider')
    const providerCtor = HocuspocusProvider as unknown as { __instances?: unknown[] }
    if (providerCtor.__instances) providerCtor.__instances.length = 0
    // Already unmounted in afterEach, so the observers are gone; this clears the data behind them.
    const { resetTestQueryClients } = await import('@/tests/unit.helpers')
    resetTestQueryClients()
}

afterEach(async () => {
    mockState.headers.clear()

    try {
        try {
            // Unmount first, so nothing can start a mutation between the check and the rollback.
            cleanup()
            const { pendingTestMutationCount, pendingTestMutationDescriptions, settleTestQueries } =
                await import('@/tests/unit.helpers')
            const pending = pendingTestMutationCount()
            if (pending) {
                // Named here rather than left to the reporter: this throws from a hook, which the
                // github-actions reporter surfaces as a bare error with no test attached.
                const testName = expect.getState().currentTestName ?? '<unknown test>'
                const details = pendingTestMutationDescriptions().join('; ')
                // Failing beats warning: an escaped write would let the test pass. Mechanism in PR #1034.
                throw new Error(
                    `${pending} mutation(s) still pending at teardown in "${testName}" [${details}]; await the outcome in the test.`,
                )
            }
            await settleTestQueries([...inFlightSessionReads])
            await flushDeferred()
        } finally {
            // The check can throw; the transaction still has to go, or its rows outlive the test.
            await testTransaction.rollback()
            // Between here and the next test's start() there is no transaction to nest into, so a
            // straggling write autocommits and a straggling db.transaction() commits for real.
            // Re-arming makes both a savepoint inside a transaction the next rollback discards.
            testTransaction.start()
        }
    } finally {
        await resetTestEnvironment()
    }
})

afterAll(async () => {
    try {
        // close() ends the connections without a ROLLBACK, so the drain has to finish first.
        // afterEach already settled the mutations, leaving only deferred work; the extra turn is
        // best effort for dispatched promises, not a barrier.
        await flushDeferred()
        await new Promise((resolve) => setImmediate(resolve))
    } finally {
        await testTransaction.close()
    }
})

// happy-dom dispatches selectionchange synchronously inside setBaseAndExtent, before it records the
// direction, so Lexical re-reads a backward selection as forward. Browsers queue the event, so
// deliver it after the call instead (happy-dom 21.0.4, Selection.ts #associateRange).
if (typeof Selection !== 'undefined') {
    const domSetBaseAndExtent = Selection.prototype.setBaseAndExtent
    let settingBaseAndExtent = false
    document.addEventListener('selectionchange', (event) => settingBaseAndExtent && event.stopImmediatePropagation(), {
        capture: true,
    })
    Selection.prototype.setBaseAndExtent = function (...args) {
        settingBaseAndExtent = true
        try {
            domSetBaseAndExtent.apply(this, args)
        } finally {
            settingBaseAndExtent = false
        }
        queueMicrotask(() => document.dispatchEvent(new Event('selectionchange')))
    }
}
