import { vi } from 'vitest'
import * as Y from 'yjs'
import { act, describe, expect, it, mockClerkSession, renderHook, waitFor } from '@/tests/unit.helpers'
import { CODE_DECISIONS, type CodeDecision } from '@/lib/review-decision'
import { createFakeYjsProvider, type FakeYjsProvider } from '@/tests/yjs.helpers'
import { useYjsDecisionMap } from './use-yjs-decision-map'

const MAP_NAME = 'codeReviewDecision'
const CLERK_USER_ID = 'user_reviewer_a'
const OWN_KEY = `decision:${CLERK_USER_ID}`

const signInReviewer = () =>
    mockClerkSession({ clerkUserId: CLERK_USER_ID, userId: crypto.randomUUID(), orgSlug: 'openstax' })

const setupHook = (provider: FakeYjsProvider) => {
    const onRestore = vi.fn()
    const hook = renderHook(() =>
        useYjsDecisionMap<CodeDecision>({
            provider: provider as unknown as Parameters<typeof useYjsDecisionMap>[0]['provider'],
            mapName: MAP_NAME,
            decisions: CODE_DECISIONS,
            selected: null,
            onRestore,
        }),
    )
    return { hook, onRestore }
}

describe('useYjsDecisionMap', () => {
    it('writes to the map it is given and leaves other maps of the document alone', async () => {
        const doc = new Y.Doc()
        doc.getMap('evaluationCriteria').set('question-1', 'yes')
        const provider = createFakeYjsProvider(doc)
        const { hook } = setupHook(provider)

        act(() => provider.triggerSynced())
        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        act(() => hook.result.current.pushDecision('needs-clarification'))

        expect(doc.getMap(MAP_NAME).get('decision')).toBe('needs-clarification')
        expect(doc.getMap('evaluationCriteria').toJSON()).toEqual({ 'question-1': 'yes' })
    })

    it('restores a decision from its own map only', async () => {
        const doc = new Y.Doc()
        doc.getMap('outputsDecision').set('decision', 'share-outputs')
        doc.getMap(MAP_NAME).set('decision', 'approve')
        const provider = createFakeYjsProvider(doc)
        const { hook, onRestore } = setupHook(provider)

        act(() => provider.triggerSynced())

        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        expect(onRestore).toHaveBeenLastCalledWith('approve')
    })

    it('selects nothing for a stored value outside the allowed decisions', async () => {
        const doc = new Y.Doc()
        doc.getMap(MAP_NAME).set('decision', 'reject')
        const provider = createFakeYjsProvider(doc)
        const { hook, onRestore } = setupHook(provider)

        act(() => provider.triggerSynced())

        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        expect(onRestore).toHaveBeenLastCalledWith(null)
    })

    it("writes the pick under the reviewer's own key as well as the shared one", async () => {
        signInReviewer()
        const doc = new Y.Doc()
        const provider = createFakeYjsProvider(doc)
        const { hook } = setupHook(provider)

        act(() => provider.triggerSynced())
        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        act(() => hook.result.current.pushDecision('approve'))

        expect(doc.getMap(MAP_NAME).get('decision')).toBe('approve')
        expect(doc.getMap(MAP_NAME).get(OWN_KEY)).toBe('approve')
    })

    it("restores the reviewer's own pick after a reload and keeps it when a peer picks the other one", async () => {
        signInReviewer()
        const doc = new Y.Doc()
        doc.getMap(MAP_NAME).set(OWN_KEY, 'approve')
        doc.getMap(MAP_NAME).set('decision', 'needs-clarification')
        const provider = createFakeYjsProvider(doc)
        const { hook, onRestore } = setupHook(provider)

        act(() => provider.triggerSynced())
        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        expect(onRestore).toHaveBeenLastCalledWith('approve')
        onRestore.mockClear()

        act(() => {
            doc.getMap(MAP_NAME).set('decision', 'needs-clarification')
        })

        expect(onRestore).not.toHaveBeenCalled()
    })

    it("does not put the reviewer's older pick back into the shared draft on a re-sync", async () => {
        signInReviewer()
        const doc = new Y.Doc()
        const provider = createFakeYjsProvider(doc)
        const { hook, onRestore } = setupHook(provider)
        act(() => provider.triggerSynced())
        await waitFor(() => expect(hook.result.current.isSynced).toBe(true))
        act(() => hook.result.current.pushDecision('approve'))

        act(() => {
            doc.getMap(MAP_NAME).set('decision', 'needs-clarification')
        })
        onRestore.mockClear()
        act(() => provider.triggerSynced())

        expect(doc.getMap(MAP_NAME).get('decision')).toBe('needs-clarification')
        expect(onRestore).not.toHaveBeenCalledWith('needs-clarification')
    })
})
