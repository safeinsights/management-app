import { vi } from 'vitest'
import {
    beforeEach,
    createTestProposalDraft,
    db,
    describe,
    expect,
    faker,
    it,
    renderHook,
    waitFor,
} from '@/tests/unit.helpers'
import { useForm } from '@mantine/form'
import * as Y from 'yjs'
import { type HocuspocusProviderHandle } from '@/tests/hocuspocus.mock'
import { proposalFieldsDocName } from '@/lib/collaboration-documents'
import {
    initialProposalValues,
    PROPOSAL_PAGE_COLLAB_KEYS,
    type ProposalFormValues,
} from '@/app/[orgSlug]/study/[studyId]/proposal/schema'
import { getYjsDocumentUpdatedAtAction } from '@/server/actions/editor.actions'
import { useYjsFormMap } from './use-yjs-form-map'

// Dynamic import inside the factory: a top-level import leaves the binding in TDZ once vitest
// hoists vi.mock above it, throwing "Cannot access __vi_import_N__ before initialization" on CI.
vi.mock('@hocuspocus/provider', async () => {
    const { createHocuspocusMock } = await import('@/tests/hocuspocus.mock')
    return createHocuspocusMock({ withYDoc: true })
})

// Real by default. A test overrides it only for a transport failure, which a real action never throws.
vi.mock('@/server/actions/editor.actions', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/server/actions/editor.actions')>()
    return { ...actual, getYjsDocumentUpdatedAtAction: vi.fn(actual.getYjsDocumentUpdatedAtAction) }
})

import * as HocuspocusModule from '@hocuspocus/provider'

const constructed = (HocuspocusModule as unknown as { __constructed: HocuspocusProviderHandle[] }).__constructed

const newWebsocketProvider = () => new HocuspocusModule.HocuspocusProviderWebsocket(undefined as never)

const buildProposalForm = (overrides: Partial<ProposalFormValues> = {}) => {
    const initial = { ...initialProposalValues, ...overrides }
    return renderHook(() => useForm<ProposalFormValues>({ mode: 'uncontrolled', initialValues: initial }))
}

const setupCollabHook = ({
    studyId,
    formInitial,
    websocketProvider = newWebsocketProvider(),
}: {
    studyId: string
    formInitial: Partial<ProposalFormValues>
    websocketProvider?: ReturnType<typeof newWebsocketProvider> | null
}) => {
    const { result: formResult } = buildProposalForm(formInitial)
    const form = formResult.current
    const hookResult = renderHook(() =>
        useYjsFormMap({
            studyId,
            form,
            websocketProvider,
        }),
    )
    return { form, hookResult }
}

// What the DRAFT Step 2 editor passes: no `title`, which Step 1 owns (OTTER-690).
const DRAFT_KEYS = ['datasets', 'piUserId', 'piName'] as const

const createDraftStudy = (slugTag: string, formTitle = 'Original') =>
    createTestProposalDraft({
        enclaveSlug: `yjs-${slugTag}-enclave`,
        studyInfo: { title: formTitle },
    })

describe('useYjsFormMap', () => {
    beforeEach(() => {
        constructed.length = 0
    })

    it('cold load: seeds the Y.Map from form initial values when no yjsDocument row exists', async () => {
        const { studyId } = await createDraftStudy('cold')
        const piUserId = faker.string.uuid()

        const { hookResult } = setupCollabHook({
            studyId,
            formInitial: {
                title: 'Original',
                datasets: ['ds-1'],
                piName: 'PI',
                piUserId,
            },
        })

        expect(constructed).toHaveLength(1)
        await constructed[0].syncWhenAttached()

        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        const fieldsMap = hookResult.result.current.fieldsMap
        expect(fieldsMap).not.toBeNull()
        expect(fieldsMap!.get('title')).toBe('Original')
        expect(fieldsMap!.get('datasets')).toEqual(['ds-1'])
        expect(fieldsMap!.get('piName')).toBe('PI')
        expect(fieldsMap!.get('piUserId')).toBe(piUserId)
    })

    // OTTER-690: seeding `title` from the DRAFT Step 2 editor would let a blank or stale
    // collaborative copy reach the column through the server-side mirror.
    it('cold load: seeds only the keys the caller asked for', async () => {
        const { studyId } = await createDraftStudy('cold-scoped')

        const { result: formResult } = buildProposalForm({
            title: 'Owned by Step 1',
            datasets: ['ds-1'],
            piName: 'PI',
            piUserId: faker.string.uuid(),
        })
        // Built once outside the render callback; a fresh provider per render re-runs the effect
        // under test forever.
        const websocketProvider = newWebsocketProvider()
        const hookResult = renderHook(() =>
            useYjsFormMap({
                studyId,
                form: formResult.current,
                websocketProvider,
                collabKeys: DRAFT_KEYS,
            }),
        )

        expect(constructed).toHaveLength(1)
        await constructed[0].syncWhenAttached()

        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        const fieldsMap = hookResult.result.current.fieldsMap!
        expect(fieldsMap.get('title')).toBeUndefined()
        expect(fieldsMap.get('datasets')).toEqual(['ds-1'])
        expect(fieldsMap.get('piName')).toBe('PI')
    })

    // Pre-OTTER-690 drafts still hold a `title` key, which would otherwise overwrite the Step 1
    // title on reopen.
    it('ignores a remote title when the caller did not ask for it', async () => {
        const { studyId } = await createDraftStudy('remote-scoped', 'Owned by Step 1')

        const { result: formResult } = buildProposalForm({
            title: 'Owned by Step 1',
            datasets: ['ds-1'],
            piName: 'PI',
            piUserId: faker.string.uuid(),
        })
        const form = formResult.current
        const websocketProvider = newWebsocketProvider()
        const hookResult = renderHook(() =>
            useYjsFormMap({
                studyId,
                form,
                websocketProvider,
                collabKeys: DRAFT_KEYS,
            }),
        )

        const handle = constructed[0]
        await handle.syncWhenAttached()
        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        const remoteOrigin = Symbol('remote')
        const document = handle.document!
        document.transact(() => {
            document.getMap('fields').set('title', 'Stale collaborative title')
            document.getMap('fields').set('datasets', ['ds-2'])
        }, remoteOrigin)

        await waitFor(() => expect(form.getValues().datasets).toEqual(['ds-2']))
        expect(form.getValues().title).toBe('Owned by Step 1')
    })

    it('warm load: applies CRDT state pushed before sync to the form when a yjsDocument row exists', async () => {
        const { studyId } = await createDraftStudy('warm', 'OriginalForm')

        // The row only gates the warm-load branch; the mock cannot read it back as CRDT bytes, so
        // the Y.applyUpdate below supplies the content the form actually sees.
        await db
            .insertInto('yjsDocument')
            .values({
                name: proposalFieldsDocName(studyId),
                studyId,
                data: Buffer.from([0]),
            })
            .execute()

        const { form, hookResult } = setupCollabHook({
            studyId,
            formInitial: { title: 'OriginalForm', datasets: [], piName: 'PI', piUserId: faker.string.uuid() },
        })

        expect(constructed).toHaveLength(1)
        const handle = constructed[0]

        // Simulates the server pushing persisted CRDT state in before the synced event fires.
        const seedDoc = new Y.Doc()
        seedDoc.getMap('fields').set('title', 'FromCRDT')
        Y.applyUpdate(handle.document!, Y.encodeStateAsUpdate(seedDoc))

        await handle.syncWhenAttached()

        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))
        await waitFor(() => expect(form.getValues().title).toBe('FromCRDT'))
        expect(form.isDirty()).toBe(false)
    })

    // Drafts saved on Step 1 while it owned the datasets have them only in the row (OTTER-803).
    it('warm load: keeps row-seeded datasets when the collaborative doc has no datasets key', async () => {
        const { studyId } = await createDraftStudy('warm-no-datasets')
        await db
            .insertInto('yjsDocument')
            .values({
                name: proposalFieldsDocName(studyId),
                studyId,
                data: Buffer.from([0]),
            })
            .execute()

        const { result: formResult } = buildProposalForm({ datasets: ['ds-step-1'], piName: 'PI' })
        const form = formResult.current
        const websocketProvider = newWebsocketProvider()
        const hookResult = renderHook(() =>
            useYjsFormMap({ studyId, form, websocketProvider, collabKeys: PROPOSAL_PAGE_COLLAB_KEYS }),
        )

        const handle = constructed[0]
        const seedDoc = new Y.Doc()
        seedDoc.getMap('fields').set('piName', 'Remote PI')
        Y.applyUpdate(handle.document!, Y.encodeStateAsUpdate(seedDoc))

        await handle.syncWhenAttached()

        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))
        await waitFor(() => expect(form.getValues().piName).toBe('Remote PI'))
        expect(form.getValues().datasets).toEqual(['ds-step-1'])
    })

    // A session that never reports synced holds the datasets field disabled for good (OTTER-1066).
    it('syncs with the remote values when the document lookup never answers', async () => {
        const { studyId } = await createDraftStudy('lookup-fails')
        vi.mocked(getYjsDocumentUpdatedAtAction).mockRejectedValueOnce(new TypeError('Failed to fetch'))

        const { form, hookResult } = setupCollabHook({
            studyId,
            formInitial: { title: 'Original', datasets: ['ds-row'], piName: 'PI' },
        })

        const handle = constructed[0]
        const seedDoc = new Y.Doc()
        seedDoc.getMap('fields').set('datasets', ['ds-remote'])
        Y.applyUpdate(handle.document!, Y.encodeStateAsUpdate(seedDoc))

        await handle.syncWhenAttached()

        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))
        expect(form.getValues().datasets).toEqual(['ds-remote'])
        // Nothing seeded: the doc may exist with values this client has not read.
        expect(handle.document!.getMap('fields').has('title')).toBe(false)
    })

    it('remote update applies to local form mid-session', async () => {
        const { studyId } = await createDraftStudy('remote')

        const { form, hookResult } = setupCollabHook({
            studyId,
            formInitial: {
                title: 'Original',
                datasets: ['ds-1'],
                piName: 'PI',
                piUserId: faker.string.uuid(),
            },
        })

        expect(constructed).toHaveLength(1)
        const handle = constructed[0]
        await handle.syncWhenAttached()
        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        // A non-LOCAL_ORIGIN origin so the hook's observer treats it as a remote update.
        const remoteOrigin = Symbol('remote')
        const document = handle.document!
        document.transact(() => {
            document.getMap('fields').set('title', 'Remote')
        }, remoteOrigin)

        await waitFor(() => expect(form.getValues().title).toBe('Remote'))
        expect(form.isDirty()).toBe(false)
    })

    it('local writes via pushField propagate to a remote peer with the LOCAL_ORIGIN tag', async () => {
        const { studyId } = await createDraftStudy('local')

        const { hookResult } = setupCollabHook({
            studyId,
            formInitial: {
                title: 'Original',
                datasets: ['ds-1'],
                piName: 'PI',
                piUserId: faker.string.uuid(),
            },
        })

        expect(constructed).toHaveLength(1)
        const handle = constructed[0]
        await handle.syncWhenAttached()
        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        const peerB = new Y.Doc()
        // Pre-sync the baseline before applying incremental updates.
        Y.applyUpdate(peerB, Y.encodeStateAsUpdate(handle.document!))

        const capturedOrigins: unknown[] = []
        handle.document!.on('update', (update: Uint8Array, origin: unknown) => {
            capturedOrigins.push(origin)
            Y.applyUpdate(peerB, update, origin)
        })

        hookResult.result.current.pushField('datasets', ['ds-1', 'ds-2'])

        expect(handle.document!.getMap('fields').get('datasets')).toEqual(['ds-1', 'ds-2'])

        await waitFor(() => expect(peerB.getMap('fields').get('datasets')).toEqual(['ds-1', 'ds-2']))

        const localOrigin = capturedOrigins.find(
            (o): o is symbol => typeof o === 'symbol' && (o as symbol).description === 'use-yjs-form-map.local',
        )
        expect(localOrigin).toBeDefined()
    })

    it('pushPI writes both keys in a single transact', async () => {
        const { studyId } = await createDraftStudy('pi')

        const { hookResult } = setupCollabHook({
            studyId,
            formInitial: {
                title: 'Original',
                datasets: ['ds-1'],
                piName: 'PI',
                piUserId: faker.string.uuid(),
            },
        })

        expect(constructed).toHaveLength(1)
        await constructed[0].syncWhenAttached()
        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        const fieldsMap = hookResult.result.current.fieldsMap!
        const events: Y.YMapEvent<unknown>[] = []
        const observer = (event: Y.YMapEvent<unknown>) => events.push(event)
        fieldsMap.observe(observer)

        const newPiId = faker.string.uuid()
        hookResult.result.current.pushPI(newPiId, 'Dr. PI')

        expect(events).toHaveLength(1)
        expect(events[0].keysChanged).toEqual(new Set(['piName', 'piUserId']))
        expect(fieldsMap.get('piName')).toBe('Dr. PI')
        expect(fieldsMap.get('piUserId')).toBe(newPiId)

        fieldsMap.unobserve(observer)
    })

    it('does not mark fields edited when seeding initial values on first sync', async () => {
        const { studyId } = await createDraftStudy('seed-not-edit')

        const { hookResult } = setupCollabHook({
            studyId,
            formInitial: { title: 'Original', datasets: ['ds-1'], piName: 'PI', piUserId: faker.string.uuid() },
        })

        await constructed[0].syncWhenAttached()
        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        expect(hookResult.result.current.fieldsMap!.get('title')).toBe('Original')
        expect(hookResult.result.current.editedKeys.size).toBe(0)
    })

    it('marks only the pushed field as edited, and only on an actual write', async () => {
        const { studyId } = await createDraftStudy('edit-keys')

        const { hookResult } = setupCollabHook({
            studyId,
            formInitial: { title: 'Original', datasets: ['ds-1'], piName: 'PI', piUserId: faker.string.uuid() },
        })

        await constructed[0].syncWhenAttached()
        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        // A no-op push (value already in the map) must not flag the field.
        hookResult.result.current.pushField('title', 'Original')
        hookResult.result.current.pushField('datasets', ['ds-1', 'ds-2'])

        await waitFor(() => expect(hookResult.result.current.editedKeys.has('datasets')).toBe(true))
        expect(hookResult.result.current.editedKeys.has('title')).toBe(false)
        expect(hookResult.result.current.editedKeys.size).toBe(1)
    })

    it('marks both PI keys as edited on pushPI', async () => {
        const { studyId } = await createDraftStudy('edit-pi')

        const { hookResult } = setupCollabHook({
            studyId,
            formInitial: { title: 'Original', datasets: ['ds-1'], piName: 'PI', piUserId: faker.string.uuid() },
        })

        await constructed[0].syncWhenAttached()
        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        hookResult.result.current.pushPI(faker.string.uuid(), 'Dr. New')

        await waitFor(() => expect(hookResult.result.current.editedKeys.has('piName')).toBe(true))
        expect(hookResult.result.current.editedKeys.has('piUserId')).toBe(true)
        expect(hookResult.result.current.editedKeys.has('title')).toBe(false)
    })

    it('remote updates do not mark fields as edited', async () => {
        const { studyId } = await createDraftStudy('remote-not-edit')

        const { form, hookResult } = setupCollabHook({
            studyId,
            formInitial: { title: 'Original', datasets: ['ds-1'], piName: 'PI', piUserId: faker.string.uuid() },
        })

        const handle = constructed[0]
        await handle.syncWhenAttached()
        await waitFor(() => expect(hookResult.result.current.isSynced).toBe(true))

        const remoteOrigin = Symbol('remote')
        const document = handle.document!
        document.transact(() => {
            document.getMap('fields').set('title', 'Remote')
        }, remoteOrigin)

        await waitFor(() => expect(form.getValues().title).toBe('Remote'))
        expect(hookResult.result.current.editedKeys.size).toBe(0)
    })

    it('hook is inert without a websocket provider', () => {
        const studyId = faker.string.uuid()
        const { hookResult } = setupCollabHook({
            studyId,
            formInitial: { title: 'Original', datasets: ['ds-1'], piName: 'PI', piUserId: faker.string.uuid() },
            websocketProvider: null,
        })

        expect(constructed).toHaveLength(0)
        expect(hookResult.result.current.provider).toBeNull()
        expect(hookResult.result.current.fieldsMap).toBeNull()
        expect(hookResult.result.current.isSynced).toBe(false)
        expect(() => hookResult.result.current.pushField('title', 'X')).not.toThrow()
    })
})
