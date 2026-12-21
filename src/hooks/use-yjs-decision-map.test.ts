import { vi } from 'vitest'
import * as Y from 'yjs'
import { act, describe, expect, it, mockClerkSession, renderHook, waitFor } from '@/tests/unit.helpers'
import { CODE_DECISION_MAP_NAME, OUTPUTS_DECISION_MAP_NAME } from '@/lib/collaboration-documents'
import { CODE_DECISIONS, type CodeDecision } from '@/lib/review-decision'
import { createFakeYjsProvider, type FakeYjsProvider } from '@/tests/yjs.helpers'
import { useYjsDecisionMap } from './use-yjs-decision-map'

const DECISION_KEY = 'decision'
const CLERK_USER_ID = 'user_reviewer_a'
const OWN_KEY = `${DECISION_KEY}:${CLERK_USER_ID}`

const signInReviewer = () =>
    mockClerkSession({ clerkUserId: CLERK_USER_ID, userId: crypto.randomUUID(), orgSlug: 'openstax' })

const decisionMapOf = (doc: Y.Doc) => doc.getMap<unknown>(CODE_DECISION_MAP_NAME)

const setupHook = (provider: FakeYjsProvider | null, initialSelected: CodeDecision | null = null) => {
    const onSelect = vi.fn()
    const onRestore = vi.fn()
    const hook = renderHook(
        ({ selected }: { selected: CodeDecision | null }) =>
            useYjsDecisionMap<CodeDecision>({
                provider: provider as unknown as Parameters<typeof useYjsDecisionMap>[0]['provider'],
                mapName: CODE_DECISION_MAP_NAME,
                decisions: CODE_DECISIONS,
                selected,
                onSelect,
                onRestore,
            }),
        { initialProps: { selected: initialSelected } },
    )
    return { hook, onSelect, onRestore }
}

const setupSyncedHook = async (doc = new Y.Doc()) => {
    const provider = createFakeYjsProvider(doc)
    const { hook, onSelect, onRestore } = setupHook(provider)
    act(() => provider.triggerSynced())
    await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
    return { doc, provider, hook, onSelect, onRestore }
}

describe('useYjsDecisionMap', () => {
    it('sets the local value and writes the document in one call', async () => {
        const { doc, hook, onSelect } = await setupSyncedHook()

        act(() => hook.result.current.select('approve'))

        expect(onSelect).toHaveBeenCalledExactlyOnceWith('approve')
        expect(decisionMapOf(doc).get(DECISION_KEY)).toBe('approve')
    })

    it('writes to the map it is given and leaves other maps of the document alone', async () => {
        const doc = new Y.Doc()
        doc.getMap('evaluationCriteria').set('question-1', 'yes')
        const { hook } = await setupSyncedHook(doc)

        act(() => hook.result.current.select('needs-clarification'))

        expect(decisionMapOf(doc).get(DECISION_KEY)).toBe('needs-clarification')
        expect(doc.getMap('evaluationCriteria').toJSON()).toEqual({ 'question-1': 'yes' })
    })

    it('restores a decision from its own map only', async () => {
        const doc = new Y.Doc()
        doc.getMap(OUTPUTS_DECISION_MAP_NAME).set(DECISION_KEY, 'share-outputs')
        decisionMapOf(doc).set(DECISION_KEY, 'approve')

        const { onRestore } = await setupSyncedHook(doc)

        expect(onRestore).toHaveBeenLastCalledWith('approve')
    })

    it('reports no decision when the document carries none', async () => {
        const { onRestore } = await setupSyncedHook()

        expect(onRestore).toHaveBeenCalledWith(null)
    })

    it('selects nothing for a stored value outside the allowed decisions', async () => {
        const doc = new Y.Doc()
        decisionMapOf(doc).set(DECISION_KEY, 'reject')

        const { onRestore } = await setupSyncedHook(doc)

        expect(onRestore).toHaveBeenLastCalledWith(null)
    })

    it('keeps a choice made before the document arrived, rather than wiping it', async () => {
        const doc = new Y.Doc()
        const provider = createFakeYjsProvider(doc)
        const { hook, onRestore } = setupHook(provider, 'approve')

        act(() => provider.triggerSynced())

        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        expect(decisionMapOf(doc).get(DECISION_KEY)).toBe('approve')
        expect(onRestore).toHaveBeenCalledWith('approve')
    })

    it('keeps a decision chosen before the document arrived, even before the prop catches up', async () => {
        const doc = new Y.Doc()
        const provider = createFakeYjsProvider(doc)
        const { hook } = setupHook(provider)

        // The click lands before the sync and `selected` never catches up, which is the ordering
        // the effect refreshing selectedRef cannot guarantee.
        act(() => hook.result.current.select('approve'))
        act(() => provider.triggerSynced())

        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        expect(decisionMapOf(doc).get(DECISION_KEY)).toBe('approve')
    })

    it('lets the document win over a local choice it already disagrees with', async () => {
        const doc = new Y.Doc()
        decisionMapOf(doc).set(DECISION_KEY, 'needs-clarification')
        const provider = createFakeYjsProvider(doc)
        const { hook, onRestore } = setupHook(provider, 'approve')

        act(() => provider.triggerSynced())

        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        expect(onRestore).toHaveBeenCalledWith('needs-clarification')
    })

    it('applies a decision a peer makes later', async () => {
        const { doc, onRestore } = await setupSyncedHook()
        onRestore.mockClear()

        act(() => {
            decisionMapOf(doc).set(DECISION_KEY, 'needs-clarification')
        })

        expect(onRestore).toHaveBeenCalledWith('needs-clarification')
    })

    it('applies a peer update that lands in the same tick as the sync', async () => {
        const doc = new Y.Doc()
        const provider = createFakeYjsProvider(doc)
        const { hook, onRestore } = setupHook(provider)

        act(() => {
            provider.triggerSynced()
            decisionMapOf(doc).set(DECISION_KEY, 'needs-clarification')
        })

        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        expect(onRestore).toHaveBeenCalledWith('needs-clarification')
    })

    it('leaves a decision this reviewer picked when a peer picks the other one', async () => {
        const { doc, hook, onRestore } = await setupSyncedHook()
        act(() => hook.result.current.select('needs-clarification'))
        onRestore.mockClear()

        act(() => {
            decisionMapOf(doc).set(DECISION_KEY, 'approve')
        })

        // Submitting cannot be undone, so a peer must not move the radio out from under the
        // reviewer about to click it.
        expect(onRestore).not.toHaveBeenCalled()
    })

    it("keeps this reviewer's radio through a re-sync, without overwriting a peer's newer pick", async () => {
        const { doc, provider, hook, onRestore } = await setupSyncedHook()
        act(() => hook.result.current.select('needs-clarification'))
        hook.rerender({ selected: 'needs-clarification' })

        act(() => {
            decisionMapOf(doc).set(DECISION_KEY, 'approve')
        })
        onRestore.mockClear()
        act(() => provider.triggerSynced())

        expect(decisionMapOf(doc).get(DECISION_KEY)).toBe('approve')
        expect(onRestore).not.toHaveBeenCalledWith('approve')
    })

    it('does not echo its own write back as a restore', async () => {
        const { hook, onRestore } = await setupSyncedHook()
        onRestore.mockClear()

        act(() => hook.result.current.select('approve'))

        expect(onRestore).not.toHaveBeenCalled()
    })

    it('still sets the local value without a provider, as in single user editing', () => {
        const { hook, onSelect, onRestore } = setupHook(null)

        act(() => hook.result.current.select('approve'))

        expect(onSelect).toHaveBeenCalledExactlyOnceWith('approve')
        expect(hook.result.current.isSynced).toBe(false)
        expect(onRestore).not.toHaveBeenCalled()
    })

    it("writes the pick under the reviewer's own key as well as the shared one", async () => {
        signInReviewer()
        const { doc, hook } = await setupSyncedHook()

        act(() => hook.result.current.select('approve'))

        expect(decisionMapOf(doc).get(DECISION_KEY)).toBe('approve')
        expect(decisionMapOf(doc).get(OWN_KEY)).toBe('approve')
    })

    it("restores the reviewer's own pick after a reload and keeps it when a peer picks the other one", async () => {
        signInReviewer()
        const doc = new Y.Doc()
        decisionMapOf(doc).set(OWN_KEY, 'approve')
        decisionMapOf(doc).set(DECISION_KEY, 'needs-clarification')
        const { onRestore } = await setupSyncedHook(doc)
        expect(onRestore).toHaveBeenLastCalledWith('approve')
        onRestore.mockClear()

        act(() => {
            decisionMapOf(doc).set(DECISION_KEY, 'needs-clarification')
        })

        expect(onRestore).not.toHaveBeenCalled()
    })

    it("does not put the reviewer's older pick back into the shared draft on a re-sync", async () => {
        signInReviewer()
        const { doc, provider, hook, onRestore } = await setupSyncedHook()
        act(() => hook.result.current.select('approve'))

        act(() => {
            decisionMapOf(doc).set(DECISION_KEY, 'needs-clarification')
        })
        onRestore.mockClear()
        act(() => provider.triggerSynced())

        expect(decisionMapOf(doc).get(DECISION_KEY)).toBe('needs-clarification')
        expect(onRestore).not.toHaveBeenCalledWith('needs-clarification')
    })
})
