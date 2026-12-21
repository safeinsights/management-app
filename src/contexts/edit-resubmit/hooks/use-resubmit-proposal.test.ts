import { vi } from 'vitest'
import {
    act,
    beforeEach,
    createTestProposalDraft,
    captureStudyEvents,
    createTestQueryWrapper,
    db,
    describe,
    expect,
    it,
    renderHook,
    setTestStudyStatus,
    waitFor,
    waitForPendingMutations,
    type Mock,
} from '@/tests/unit.helpers'
import { memoryRouter } from 'next-router-mock'
import { notifications } from '@mantine/notifications'
import { useForm } from '@mantine/form'
import { zod4Resolver as zodResolver } from 'mantine-form-zod-resolver'
import { Routes } from '@/lib/routes'
import { lexicalJson } from '@/lib/lexical'
import {
    draftProposalFormSchema,
    initialProposalValues,
    type ProposalFormValues,
} from '@/app/[orgSlug]/study/[studyId]/proposal/schema'
import { SUBMIT_BUTTON_ID } from '@/app/[orgSlug]/study/[studyId]/proposal/field-ids'
import { initialResubmitNoteValue, resubmitNoteSchema, type ResubmitNoteValue } from '@/schema/resubmission-note'
import {
    SUBMIT_FAILURE_MESSAGE,
    SUBMIT_FAILURE_TITLE,
    SUBMIT_FAILURE_UNSAVED_MESSAGE,
    SUBMIT_SUCCESS_TITLE,
} from '@/contexts/proposal/hooks/submission-toasts'
import { useResubmitProposal } from './use-resubmit-proposal'
import { useStudyEvents } from '@/hooks/use-study-events'

const buildValidProposalValues = (piUserId: string): ProposalFormValues => ({
    title: 'Resubmitted Title',
    datasets: ['ds-1'],
    researchQuestions: lexicalJson('What works for retention?'),
    projectSummary: lexicalJson('Examines retention strategies in detail.'),
    impact: lexicalJson('Findings inform future curriculum design.'),
    additionalNotes: '',
    piName: 'Dr. PI',
    piUserId,
})

const VALID_NOTE = Array.from({ length: 50 }, (_, i) => `word${i}`).join(' ')

type HookArgs = {
    studyId: string
    values: ProposalFormValues
    note?: string
    flushNote?: () => Promise<boolean>
    canSubmitNote?: () => boolean
    withValidation?: boolean
}

const renderResubmit = ({
    studyId,
    values,
    note = VALID_NOTE,
    flushNote = () => Promise.resolve(true),
    canSubmitNote = () => true,
    withValidation = false,
}: HookArgs) =>
    renderHook(
        () => {
            const form = useForm<ProposalFormValues>({
                mode: 'controlled',
                initialValues: values,
                validate: withValidation ? zodResolver(draftProposalFormSchema) : undefined,
            })
            const noteForm = useForm<ResubmitNoteValue>({
                mode: 'controlled',
                initialValues: { ...initialResubmitNoteValue, resubmissionNote: note },
                validate: withValidation ? zodResolver(resubmitNoteSchema) : undefined,
            })
            const resubmit = useResubmitProposal({ studyId, form, noteForm, flushNote, canSubmitNote })
            return { form, noteForm, ...resubmit }
        },
        { wrapper: createTestQueryWrapper() },
    )

const failureToast = () =>
    (notifications.show as Mock).mock.calls.find(
        ([arg]) => arg && (arg as { title?: string }).title === SUBMIT_FAILURE_TITLE,
    )

describe('useResubmitProposal', () => {
    let tabId: string

    beforeEach(() => {
        // Rendered without the study layout, so every hook reads the context's default tab id.
        tabId = renderHook(() => useStudyEvents()).result.current.tabId
        memoryRouter.setCurrentUrl('/start')
        ;(notifications.show as Mock).mockClear()
    })

    it('successful resubmit publishes the proposal-submitted event from the server and navigates', async () => {
        const { enclave, lab, studyId, user } = await createTestProposalDraft({ enclaveSlug: 'resubmit-happy' })
        await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
        const events = captureStudyEvents()

        const { result } = renderResubmit({
            studyId,
            values: buildValidProposalValues(user.id),
        })

        await act(async () => {
            result.current.resubmit()
        })

        await waitFor(() => expect(events.events).toHaveLength(1))

        const updatedStudy = await db
            .selectFrom('study')
            .select('status')
            .where('id', '=', studyId)
            .executeTakeFirstOrThrow()
        expect(updatedStudy.status).toBe('PENDING-REVIEW')

        // Published by the action, in its transaction, naming this tab so it skips its own event.
        expect(events.events[0]).toMatchObject({
            studyId,
            change: 'proposal-submitted',
            submittedBy: { name: expect.stringMatching(/.+/) },
            orgName: enclave.name,
            originTabId: tabId,
        })

        await waitFor(() => expect(memoryRouter.asPath).toBe(Routes.studySubmitted({ orgSlug: lab.slug, studyId })))
    })

    it('a double resubmit sends the proposal once and stays locked until the page leaves', async () => {
        const { lab, studyId, user } = await createTestProposalDraft({ enclaveSlug: 'resubmit-double' })
        await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
        const events = captureStudyEvents()

        const { result } = renderResubmit({
            studyId,
            values: buildValidProposalValues(user.id),
        })

        // No render between the two calls, as with both clicks of a double-click.
        await act(async () => {
            result.current.resubmit()
            result.current.resubmit()
        })
        await waitForPendingMutations()

        await waitFor(() => expect(memoryRouter.asPath).toBe(Routes.studySubmitted({ orgSlug: lab.slug, studyId })))
        expect(events.events).toHaveLength(1)
        expect(notifications.show).not.toHaveBeenCalledWith(expect.objectContaining({ title: SUBMIT_FAILURE_TITLE }))
        expect(result.current.isSubmitting).toBe(true)
    })

    // The title field left this page (OTTER-762), so the form's copy is only a seed and must not
    // reach the study row.
    it('leaves the stored title untouched on resubmit', async () => {
        const { studyId, user } = await createTestProposalDraft({
            enclaveSlug: 'resubmit-title-owner',
            studyInfo: { title: 'Chosen on Step 1' },
        })
        await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
        const events = captureStudyEvents()

        const { result } = renderResubmit({
            studyId,
            values: { ...buildValidProposalValues(user.id), title: 'stale form copy' },
        })

        await act(async () => {
            result.current.resubmit()
        })

        await waitFor(() => expect(events.events).toHaveLength(1))

        const study = await db
            .selectFrom('study')
            .select(['title', 'status'])
            .where('id', '=', studyId)
            .executeTakeFirstOrThrow()
        expect(study.status).toBe('PENDING-REVIEW')
        expect(study.title).toBe('Chosen on Step 1')
    })

    it('announces a successful resubmission before navigating away (OTTER-762)', async () => {
        const { studyId, user } = await createTestProposalDraft({ enclaveSlug: 'resubmit-success-toast' })
        await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')

        const { result } = renderResubmit({
            studyId,
            values: buildValidProposalValues(user.id),
        })

        await act(async () => {
            result.current.resubmit()
        })

        await waitFor(() => expect(memoryRouter.asPath).toContain('/submitted'))
        const successCall = (notifications.show as Mock).mock.calls.find(
            ([arg]) => arg && (arg as { title?: string }).title === SUBMIT_SUCCESS_TITLE,
        )
        expect(successCall).toBeDefined()
        expect(successCall?.[0]).toMatchObject({ 'data-toast-kind': 'success' })
    })

    it('does not call the action or publish when validation fails', async () => {
        const { studyId } = await createTestProposalDraft({ enclaveSlug: 'resubmit-invalid' })
        await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
        const events = captureStudyEvents()

        const { result } = renderResubmit({
            studyId,
            values: initialProposalValues,
            note: '',
            withValidation: true,
        })

        act(() => {
            result.current.resubmit()
        })

        const study = await db.selectFrom('study').select('status').where('id', '=', studyId).executeTakeFirstOrThrow()
        expect(study.status).toBe('CHANGE-REQUESTED')
        expect(memoryRouter.asPath).toBe('/start')
        expect(events.events).toEqual([])
    })

    // The action deletes the shared note, so a page that never loaded it would drop co-authors' edits.
    it('refuses to resubmit while the note does not hold the shared draft', async () => {
        const { studyId, user } = await createTestProposalDraft({ enclaveSlug: 'resubmit-note-unsynced' })
        await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
        const events = captureStudyEvents()

        const { result } = renderResubmit({
            studyId,
            values: buildValidProposalValues(user.id),
            canSubmitNote: () => false,
        })

        let started: boolean | undefined
        await act(async () => {
            started = result.current.resubmit()
        })
        await waitForPendingMutations()

        expect(started).toBe(false)
        const study = await db.selectFrom('study').select('status').where('id', '=', studyId).executeTakeFirstOrThrow()
        expect(study.status).toBe('CHANGE-REQUESTED')
        expect(events.events).toEqual([])
    })

    it('shows the failure toast with the card copy and stays put when the proposal can no longer be resubmitted', async () => {
        const { studyId, user } = await createTestProposalDraft({ enclaveSlug: 'resubmit-wrong-status' })
        // Staying DRAFT rather than CHANGE-REQUESTED is what makes the action reject.
        const events = captureStudyEvents()

        const { result } = renderResubmit({
            studyId,
            values: buildValidProposalValues(user.id),
        })

        await act(async () => {
            result.current.resubmit()
        })

        await waitFor(() => expect(failureToast()).toBeDefined())
        expect(failureToast()?.[0]).toMatchObject({ 'data-toast-kind': 'error', message: SUBMIT_FAILURE_MESSAGE })
        expect(events.events).toEqual([])
        // Staying on the form is what makes "your work is saved" recoverable.
        expect(memoryRouter.asPath).toBe('/start')
    })

    it('says the work was not saved when the note flush fails too', async () => {
        const { studyId, user } = await createTestProposalDraft({ enclaveSlug: 'resubmit-note-unsaved' })

        const { result } = renderResubmit({
            studyId,
            values: buildValidProposalValues(user.id),
            flushNote: () => Promise.resolve(false),
        })

        await act(async () => {
            result.current.resubmit()
        })

        await waitFor(() => {
            expect(failureToast()?.[0]).toMatchObject({
                'data-toast-kind': 'error',
                message: SUBMIT_FAILURE_UNSAVED_MESSAGE,
            })
        })
    })

    it('says the work was not saved when the recovery save of the fields fails too', async () => {
        const { studyId, user } = await createTestProposalDraft({ enclaveSlug: 'resubmit-fields-unsaved' })
        // PENDING-REVIEW rejects both the resubmit and the draft save behind it.
        await setTestStudyStatus(studyId, 'PENDING-REVIEW')

        const { result } = renderResubmit({
            studyId,
            values: buildValidProposalValues(user.id),
        })

        // Dirty, so the recovery save runs rather than short-circuiting on a pristine form.
        act(() => {
            result.current.form.setFieldValue('impact', lexicalJson('Revised impact statement.'))
        })

        await act(async () => {
            result.current.resubmit()
        })

        await waitFor(() => {
            expect(failureToast()?.[0]).toMatchObject({
                'data-toast-kind': 'error',
                message: SUBMIT_FAILURE_UNSAVED_MESSAGE,
            })
        })
    })

    it('puts the resubmit button back in view after a failure (OTTER-762)', async () => {
        const { studyId, user } = await createTestProposalDraft({ enclaveSlug: 'resubmit-scroll' })

        // A real node under the real id, so this asserts the Resubmit button was scrolled to rather
        // than merely that some scroll happened.
        const submitButton = document.createElement('button')
        submitButton.id = SUBMIT_BUTTON_ID
        submitButton.scrollIntoView = vi.fn()
        document.body.appendChild(submitButton)

        const { result } = renderResubmit({
            studyId,
            values: buildValidProposalValues(user.id),
        })

        await act(async () => {
            result.current.resubmit()
        })

        await waitFor(() => expect(submitButton.scrollIntoView).toHaveBeenCalled())
        expect(submitButton.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' })
    })
})
