import { useEffect } from 'react'
import { useParams } from 'next/navigation'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { type Mock, describe, expect, it, vi } from 'vitest'
import { notifications } from '@mantine/notifications'
import {
    advanceTimers,
    afterEach,
    cleanupWorkspaceDirs,
    codeResubmissionNoteDraftOf,
    createTestQueryClient,
    createWorkspaceDir,
    db,
    fakeTimeouts,
    fireEvent,
    insertTestJobStatuses,
    insertTestSubmittedCode,
    mockSessionWithTestData,
    noteProviderStub,
    renderWithProviders,
    restoreRealTimers,
    screen,
    waitFor,
    waitForPendingMutations,
    writeWorkspaceFiles,
    captureStudyEvents,
} from '@/tests/unit.helpers'
import { stubJobQueue } from '@/tests/job-queue.helpers'
import { queryKeys } from '@/lib/query-keys'
import { lexicalJson } from '@/lib/lexical'
import { EditCodeResubmitProvider, useEditCodeResubmit } from './context'
import { resubmitStudyCodeAction, saveCodeResubmissionNoteDraftAction } from '@/server/actions/study-code.actions'
import {
    CODE_SUBMIT_FAILURE_TITLE,
    CODE_SUBMIT_SUCCESS_TITLE,
    IDE_CHANGES_MISSING_TITLE,
} from '@/contexts/proposal/hooks/submission-toasts'

// Real by default. A save that rejects after the provider unmounts is a transport failure no real
// action produces, so that test fails the call itself.
vi.mock(import('@/server/actions/study-code.actions'), async (importOriginal) => {
    const actual = await importOriginal()
    return {
        ...actual,
        saveCodeResubmissionNoteDraftAction: vi.fn(actual.saveCodeResubmissionNoteDraftAction),
        resubmitStudyCodeAction: vi.fn(actual.resubmitStudyCodeAction),
    }
})

// A resubmit emails the reviewers once it commits. Spread the real module: mailer reads SI_EMAIL from it.
vi.mock(import('@/server/mailgun'), async (importOriginal) => ({
    ...(await importOriginal()),
    deliver: vi.fn(),
}))

const STUDY_ID = '11111111-1111-4111-8111-111111111111'
const SINGLE_USER = { singleUserEditing: true }

const setupSubmittedCode = async ({ changesRequested = false } = {}) => {
    const { org: lab, user } = await mockSessionWithTestData({ orgType: 'lab' })
    ;(useParams as Mock).mockReturnValue({ orgSlug: lab.slug })
    return insertTestSubmittedCode({ lab, researcherId: user.id, changesRequested })
}

const workspaceRoots: string[] = []

const SYNCED_NOTE_PROVIDER = noteProviderStub({ isSynced: true })

function Harness({
    onSaveResult,
    noteProvider = SYNCED_NOTE_PROVIDER,
}: {
    onSaveResult: (result: boolean) => void
    noteProvider?: HocuspocusProvider
}) {
    const { noteForm, saveDraft, resubmit, isSubmitting, publishNoteProvider } = useEditCodeResubmit()
    useEffect(() => {
        publishNoteProvider(noteProvider)
    }, [publishNoteProvider, noteProvider])

    return (
        <>
            <button type="button" onClick={() => resubmit({ mainFileName: 'main.r' })}>
                Resubmit
            </button>
            <textarea
                aria-label="Resubmission note"
                value={noteForm.values.resubmissionNote}
                onChange={(event) => noteForm.setFieldValue('resubmissionNote', event.currentTarget.value)}
            />
            <button type="button" onClick={async () => onSaveResult(await saveDraft())}>
                Save
            </button>
            <span>{isSubmitting ? 'Submitting' : 'Idle'}</span>
        </>
    )
}

describe('EditCodeResubmitProvider', () => {
    afterEach(restoreRealTimers)
    afterEach(() => cleanupWorkspaceDirs(workspaceRoots))

    // A Server Action posts to whatever route is current, so an autosave in flight across a
    // navigation rejects; reporting it would toast on a page the researcher already left.
    it('does not report an autosave that rejects after the provider unmounts', async () => {
        ;(useParams as Mock).mockReturnValue({ orgSlug: 'lab-1' })

        const saveDraftAction = vi.mocked(saveCodeResubmissionNoteDraftAction)
        // Stays pending so the save is genuinely in flight across the unmount.
        let rejectSave: (error: Error) => void = () => {}
        saveDraftAction.mockImplementation(
            () =>
                new Promise((_resolve, reject) => {
                    rejectSave = reject
                }) as ReturnType<typeof saveCodeResubmissionNoteDraftAction>,
        )

        const onSaveResult = vi.fn()

        fakeTimeouts()
        const { unmount } = renderWithProviders(
            <EditCodeResubmitProvider studyId={STUDY_ID} orgName="Test Org" initialNote="">
                <Harness onSaveResult={onSaveResult} />
            </EditCodeResubmitProvider>,
            SINGLE_USER,
        )

        const note = 'typed right before navigating away'
        fireEvent.change(screen.getByLabelText('Resubmission note'), { target: { value: note } })
        // Jumps the 800 ms autosave debounce rather than waiting it out in real time.
        await advanceTimers(800)
        expect(saveDraftAction).toHaveBeenCalled()

        unmount()
        rejectSave(new Error('An unexpected response was received from the server.'))
        await waitForPendingMutations()

        expect(notifications.show).not.toHaveBeenCalled()
    })

    it('retries the same note after a save failure instead of marking it saved', async () => {
        const { study, job } = await setupSubmittedCode()
        const onSaveResult = vi.fn()

        renderWithProviders(
            <EditCodeResubmitProvider studyId={study.id} orgName="Test Org" initialNote="">
                <Harness onSaveResult={onSaveResult} />
            </EditCodeResubmitProvider>,
        )

        const note = 'same failed draft note'
        fireEvent.change(screen.getByLabelText('Resubmission note'), { target: { value: note } })
        await waitFor(() => expect(screen.getByLabelText('Resubmission note')).toHaveValue(note))

        // Refused until the reviewer has asked for changes.
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        await waitFor(() => expect(onSaveResult).toHaveBeenCalledWith(false))

        await insertTestJobStatuses(job.id, ['CODE-CHANGES-REQUESTED'])
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        await waitFor(() => expect(onSaveResult).toHaveBeenCalledWith(true))

        expect(await codeResubmissionNoteDraftOf(study.id)).toBe(note)
    })

    // OTTER-1147: each page autosaving its own copy into the column was the last-write-wins bug;
    // the shared Yjs document persists the note instead.
    it('does not autosave the note into the draft column in collaborative mode', async () => {
        const { study } = await setupSubmittedCode({ changesRequested: true })

        fakeTimeouts()
        renderWithProviders(
            <EditCodeResubmitProvider studyId={study.id} orgName="Test Org" initialNote="">
                <Harness onSaveResult={vi.fn()} />
            </EditCodeResubmitProvider>,
        )

        fireEvent.change(screen.getByLabelText('Resubmission note'), { target: { value: 'typed in a shared note' } })
        await advanceTimers(800)
        await waitForPendingMutations()

        expect(await codeResubmissionNoteDraftOf(study.id)).toBeNull()
    })

    // Previous step and View outputs flush the note, so the column stays a current seed.
    it('still writes the draft column on an explicit save in collaborative mode', async () => {
        const { study } = await setupSubmittedCode({ changesRequested: true })
        const onSaveResult = vi.fn()

        renderWithProviders(
            <EditCodeResubmitProvider studyId={study.id} orgName="Test Org" initialNote="">
                <Harness onSaveResult={onSaveResult} />
            </EditCodeResubmitProvider>,
        )

        fireEvent.change(screen.getByLabelText('Resubmission note'), { target: { value: 'flushed on leave' } })
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))

        await waitFor(() => expect(onSaveResult).toHaveBeenCalledWith(true))
        expect(await codeResubmissionNoteDraftOf(study.id)).toBe('flushed on leave')
    })

    it('initializes the form from initialNote, normalized to Lexical JSON', () => {
        ;(useParams as Mock).mockReturnValue({ orgSlug: 'lab-1' })

        renderWithProviders(
            <EditCodeResubmitProvider studyId={STUDY_ID} orgName="Test Org" initialNote="previously saved draft">
                <Harness onSaveResult={vi.fn()} />
            </EditCodeResubmitProvider>,
        )

        expect(screen.getByLabelText('Resubmission note')).toHaveValue(lexicalJson('previously saved draft'))
    })

    it('initializes the form verbatim when the draft is already Lexical JSON', () => {
        ;(useParams as Mock).mockReturnValue({ orgSlug: 'lab-1' })
        const draft = lexicalJson('draft saved by the collaborative editor')

        renderWithProviders(
            <EditCodeResubmitProvider studyId={STUDY_ID} orgName="Test Org" initialNote={draft}>
                <Harness onSaveResult={vi.fn()} />
            </EditCodeResubmitProvider>,
        )

        expect(screen.getByLabelText('Resubmission note')).toHaveValue(draft)
    })

    // OTTER-753: the second researcher is only kicked out if the resubmit publishes the event.
    it('publishes code-submitted from the server after a successful resubmit', async () => {
        stubJobQueue()
        const { study } = await setupSubmittedCode({ changesRequested: true })
        const events = captureStudyEvents()
        const root = await createWorkspaceDir('resubmit-broadcast')
        workspaceRoots.push(root)
        await writeWorkspaceFiles(root, study.id, { 'main.r': 'print("fixed")' })

        renderWithProviders(
            <EditCodeResubmitProvider studyId={study.id} orgName="Test Org" initialNote="fixed the loop">
                <Harness onSaveResult={vi.fn()} />
            </EditCodeResubmitProvider>,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Resubmit' }))

        // The simulated scan that follows publishes its own job-status event.
        await waitFor(() => expect(events.events.some((event) => event.change === 'code-submitted')).toBe(true))
        expect(events.events[0]).toMatchObject({
            studyId: study.id,
            change: 'code-submitted',
            submittedBy: { name: expect.stringMatching(/.+/) },
            originTabId: expect.any(String),
        })
    })

    it('warns that the IDE may hold edits when the resubmit went on without its latest push', async () => {
        ;(useParams as Mock).mockReturnValue({ orgSlug: 'lab-1' })
        vi.mocked(resubmitStudyCodeAction).mockResolvedValueOnce({
            studyJobId: 'job-1',
            studyJobIds: ['job-1'],
            ideChangesMayBeMissing: true,
        })

        renderWithProviders(
            <EditCodeResubmitProvider studyId={STUDY_ID} orgName="Test Org" initialNote="fixed the loop">
                <Harness onSaveResult={vi.fn()} />
            </EditCodeResubmitProvider>,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Resubmit' }))

        await waitFor(() =>
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({ title: IDE_CHANGES_MISSING_TITLE }),
            ),
        )
        expect(notifications.show).toHaveBeenCalledWith(expect.objectContaining({ title: CODE_SUBMIT_SUCCESS_TITLE }))
    })

    // A note that never synced holds the draft column, not the shared draft other researchers wrote.
    it('refuses to resubmit in collaborative mode until the note has synced', async () => {
        stubJobQueue()
        const { study } = await setupSubmittedCode({ changesRequested: true })
        const events = captureStudyEvents()
        const root = await createWorkspaceDir('resubmit-unsynced')
        workspaceRoots.push(root)
        await writeWorkspaceFiles(root, study.id, { 'main.r': 'print("fixed")' })

        renderWithProviders(
            <EditCodeResubmitProvider studyId={study.id} orgName="Test Org" initialNote="stale draft column">
                <Harness onSaveResult={vi.fn()} noteProvider={noteProviderStub({ isSynced: false })} />
            </EditCodeResubmitProvider>,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Resubmit' }))

        await waitForPendingMutations()
        expect(events.events).toHaveLength(0)
        const notes = await db
            .selectFrom('studyReviewComment')
            .select('id')
            .where('studyId', '=', study.id)
            .where('entryType', '=', 'RESUBMISSION-NOTE')
            .execute()
        expect(notes).toHaveLength(0)
    })

    it('a double Resubmit sends the code once and stays locked until the page leaves', async () => {
        stubJobQueue()
        const { study } = await setupSubmittedCode({ changesRequested: true })
        const events = captureStudyEvents()
        const root = await createWorkspaceDir('resubmit-double')
        workspaceRoots.push(root)
        await writeWorkspaceFiles(root, study.id, { 'main.r': 'print("fixed")' })

        renderWithProviders(
            <EditCodeResubmitProvider studyId={study.id} orgName="Test Org" initialNote="fixed the loop">
                <Harness onSaveResult={vi.fn()} />
            </EditCodeResubmitProvider>,
        )
        // No render between the two clicks, as with a double-click.
        const resubmitButton = screen.getByRole('button', { name: 'Resubmit' })
        fireEvent.click(resubmitButton)
        fireEvent.click(resubmitButton)

        await waitFor(() =>
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({ title: CODE_SUBMIT_SUCCESS_TITLE }),
            ),
        )
        await waitForPendingMutations()

        // The simulated scan publishes job-status events of its own.
        expect(events.events.filter((event) => event.change === 'code-submitted')).toHaveLength(1)
        expect(notifications.show).not.toHaveBeenCalledWith(
            expect.objectContaining({ title: CODE_SUBMIT_FAILURE_TITLE }),
        )
        expect(screen.getByText('Submitting')).toBeInTheDocument()
    })

    it('marks the cached previews of the resubmitted round stale, since the round keeps its job id', async () => {
        stubJobQueue()
        const { study, job } = await setupSubmittedCode({ changesRequested: true })
        const root = await createWorkspaceDir('resubmit-previews')
        workspaceRoots.push(root)
        await writeWorkspaceFiles(root, study.id, { 'main.r': 'print("fixed")' })
        const queryClient = createTestQueryClient()
        const previewKey = queryKeys.jobCodeFile(job.id, 'main.r')
        queryClient.setQueryData(previewKey, { fileName: 'main.r', contents: 'print("old")' })

        renderWithProviders(
            <EditCodeResubmitProvider studyId={study.id} orgName="Test Org" initialNote="fixed the loop">
                <Harness onSaveResult={vi.fn()} />
            </EditCodeResubmitProvider>,
            { queryClient },
        )
        fireEvent.click(screen.getByRole('button', { name: 'Resubmit' }))

        await waitForPendingMutations()
        expect(queryClient.getQueryState(previewKey)?.isInvalidated).toBe(true)
    })
})
