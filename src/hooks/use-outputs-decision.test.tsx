import { type ReactNode, useEffect } from 'react'
import * as Y from 'yjs'
import { vi } from 'vitest'
import {
    act,
    createTestQueryWrapper,
    db,
    describe,
    expect,
    faker,
    insertTestJobStatus,
    insertTestStudyJobData,
    it,
    mockSessionWithTestData,
    renderHook,
    waitFor,
    waitForPendingMutations,
} from '@/tests/unit.helpers'
import { notifications } from '@mantine/notifications'
import { memoryRouter } from 'next-router-mock'
import { createFakeYjsProvider } from '@/tests/yjs.helpers'
import { OUTPUTS_DECISION_MAP_NAME } from '@/lib/collaboration-documents'
import { lexicalJson } from '@/lib/lexical'
import { Routes } from '@/lib/routes'
import {
    isOutputsReviewEditable,
    OUTPUTS_DECIDED_NOTICE,
    OUTPUTS_DECISION_ERRORS,
    OUTPUTS_DECISION_FAILURE,
    OUTPUTS_FEEDBACK_MAX_CHARACTERS,
} from '@/lib/outputs-review'
import { FAILURE_NOTIFICATION_ID } from '@/components/study/outputs-decision-failure-notice'
import {
    OutputsReviewFeedbackProviderShare,
    usePublishOutputsReviewFeedbackProvider,
} from '@/lib/realtime/outputs-review-feedback-provider-context'
import { YjsWebsocketProvider } from '@/lib/realtime/yjs-websocket-context'
import { StudyKickOutProvider } from '@/hooks/use-study-status-on-reconnect'
import { useOutputsDecision } from './use-outputs-decision'
import { captureException } from '@sentry/nextjs'

vi.mock('@sentry/nextjs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@sentry/nextjs')>()
    return { ...actual, captureException: vi.fn() }
})

const LAB = 'Rice Lab'

// The hook reads the outputs editor's provider to tell whether the feedback has reached the editor
// service, so its share has to be mounted above it.
const renderDecision = (
    // Fixed per render, not per call, as a page holds them.
    ids: { orgSlug: string; studyId: string; jobId: string } = {
        orgSlug: 'openstax',
        studyId: faker.string.uuid(),
        jobId: faker.string.uuid(),
    },
) => {
    const QueryWrapper = createTestQueryWrapper()
    const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryWrapper>
            <OutputsReviewFeedbackProviderShare>{children}</OutputsReviewFeedbackProviderShare>
        </QueryWrapper>
    )

    return renderHook(
        () =>
            useOutputsDecision({
                labName: LAB,
                decryptedFiles: [],
                ...ids,
            }),
        { wrapper },
    )
}

// OTTER-675: flagging the feedback field on blur moved the submit button between mousedown and
// mouseup, costing the click that caused it, so the reviewer saw one problem per click.
describe('useOutputsDecision', () => {
    it('opens with nothing flagged', () => {
        const { result } = renderDecision()

        expect(result.current.feedbackError).toBeUndefined()
        expect(result.current.decisionError).toBeUndefined()
    })

    it('leaves an untouched empty form unflagged until a submit attempt', () => {
        const { result } = renderDecision()

        act(() => result.current.onFeedbackChange(lexicalJson('')))

        expect(result.current.feedbackError).toBeUndefined()
        expect(result.current.decisionError).toBeUndefined()
    })

    it('flags both the feedback and the decision on a single failed submit', () => {
        const { result } = renderDecision()

        act(() => result.current.attemptSubmit())

        expect(result.current.feedbackError).toBe(OUTPUTS_DECISION_ERRORS.feedbackEmpty(LAB))
        expect(result.current.decisionError).toBe(OUTPUTS_DECISION_ERRORS.decisionMissing)
        expect(result.current.confirming).toBeNull()
    })

    it('reports the over-limit error before any submit attempt', () => {
        const { result } = renderDecision()

        act(() => result.current.onFeedbackChange(lexicalJson('x'.repeat(OUTPUTS_FEEDBACK_MAX_CHARACTERS + 1))))

        expect(result.current.feedbackError).toBe(OUTPUTS_DECISION_ERRORS.feedbackTooLong)
        expect(result.current.decisionError).toBeUndefined()
    })

    it('accepts feedback at exactly the character limit', () => {
        const { result } = renderDecision()

        act(() => result.current.onFeedbackChange(lexicalJson('x'.repeat(OUTPUTS_FEEDBACK_MAX_CHARACTERS))))

        expect(result.current.feedbackError).toBeUndefined()
        expect(result.current.characterCount).toBe(OUTPUTS_FEEDBACK_MAX_CHARACTERS)
    })

    // 400 short words is past the old 300-word cap but inside 1800 characters, so this fails if
    // word counting survived.
    it('measures characters rather than words', () => {
        const { result } = renderDecision()

        act(() => result.current.onFeedbackChange(lexicalJson(Array.from({ length: 400 }, () => 'ab').join(' '))))

        expect(result.current.feedbackError).toBeUndefined()
    })

    it('treats whitespace-only feedback as empty on submit', () => {
        const { result } = renderDecision()

        act(() => result.current.onFeedbackChange(lexicalJson('   ')))
        act(() => result.current.attemptSubmit())

        expect(result.current.feedbackError).toBe(OUTPUTS_DECISION_ERRORS.feedbackEmpty(LAB))
    })

    it('clears each message as its own field is resolved', () => {
        const { result } = renderDecision()

        act(() => result.current.attemptSubmit())
        act(() => result.current.onSelect('share-outputs'))

        expect(result.current.decisionError).toBeUndefined()
        expect(result.current.feedbackError).toBe(OUTPUTS_DECISION_ERRORS.feedbackEmpty(LAB))

        act(() => result.current.onFeedbackChange(lexicalJson('Outputs look clean, no PII observed.')))

        expect(result.current.feedbackError).toBeUndefined()
    })

    it('confirms once everything is resolved', () => {
        const { result } = renderDecision()

        act(() => result.current.attemptSubmit())
        act(() => result.current.onFeedbackChange(lexicalJson('Outputs look clean, no PII observed.')))
        act(() => result.current.onSelect('share-feedback-only'))
        act(() => result.current.attemptSubmit())

        expect(result.current.confirming).toBe('share-feedback-only')
    })
})

// OTTER-726: the failure path runs the real status backstop before it speaks. With no session and
// no such study, the submit and the status read both come back as error envelopes, which is the
// shape a reviewer meets when the server refuses the decision for an ordinary reason.
describe('useOutputsDecision after a refused submit', () => {
    const renderWithBackstop = () => {
        const studyId = faker.string.uuid()
        const jobId = faker.string.uuid()
        const QueryWrapper = createTestQueryWrapper()
        const wrapper = ({ children }: { children: ReactNode }) => (
            <QueryWrapper>
                <YjsWebsocketProvider singleUserEditing>
                    <StudyKickOutProvider
                        studyId={studyId}
                        studyJobId={jobId}
                        orgSlug="openstax"
                        editableStatuses={[]}
                        isEditable={isOutputsReviewEditable}
                        redirectTarget="studyReview"
                        notice={OUTPUTS_DECIDED_NOTICE}
                    >
                        <OutputsReviewFeedbackProviderShare>{children}</OutputsReviewFeedbackProviderShare>
                    </StudyKickOutProvider>
                </YjsWebsocketProvider>
            </QueryWrapper>
        )

        return renderHook(
            () =>
                useOutputsDecision({
                    orgSlug: 'openstax',
                    studyId,
                    jobId,
                    labName: LAB,
                    decryptedFiles: [],
                }),
            { wrapper },
        )
    }

    it('closes the confirmation and reports the failure without claiming the work is saved', async () => {
        memoryRouter.setCurrentUrl('/start')
        const { result } = renderWithBackstop()

        act(() => result.current.onFeedbackChange(lexicalJson('Outputs look clean, no PII observed.')))
        act(() => result.current.onSelect('share-feedback-only'))
        act(() => result.current.attemptSubmit())
        expect(result.current.confirming).toBe('share-feedback-only')

        await act(async () => result.current.confirmSubmit())

        await waitFor(() =>
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({
                    title: OUTPUTS_DECISION_FAILURE.title,
                    // Single-user editing has no collaborative document behind it, so the feedback
                    // exists only on screen and the notice must not promise otherwise.
                    message: OUTPUTS_DECISION_FAILURE.unsaved,
                }),
            ),
        )
        expect(result.current.confirming).toBeNull()
        // The round was not decided, so the backstop must not have redirected.
        expect(memoryRouter.asPath).toBe('/start')
        expect(captureException).toHaveBeenCalledTimes(1)
        // Each confirmed attempt first takes down the notice an earlier one left.
        const failureShown = Math.min(...vi.mocked(notifications.show).mock.invocationCallOrder)
        expect(notifications.hide).toHaveBeenCalledWith(FAILURE_NOTIFICATION_ID)
        expect(vi.mocked(notifications.hide).mock.invocationCallOrder[0]).toBeLessThan(failureShown)
    })
})

// OTTER-1099: error notices never auto-close and the decided page keeps the same path, so the
// failure stayed on screen above the shared banner.
describe('useOutputsDecision retried after a failure', () => {
    it('takes the failure notice down when the retry starts and confirms the decision', async () => {
        memoryRouter.setCurrentUrl('/start')
        const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study, job } = await insertTestStudyJobData({ org })
        const { result } = renderDecision({ orgSlug: org.slug, studyId: study.id, jobId: job.id })
        const show = vi.mocked(notifications.show)
        const hide = vi.mocked(notifications.hide)
        const shownWith = (title: string) => show.mock.calls.findIndex(([notification]) => notification.title === title)

        act(() => result.current.onFeedbackChange(lexicalJson('Outputs look clean, no PII observed.')))
        act(() => result.current.onSelect('share-feedback-only'))
        act(() => result.current.attemptSubmit())
        // The job has no outputs yet, so the action refuses this first attempt.
        await act(async () => result.current.confirmSubmit())
        await waitFor(() => expect(shownWith(OUTPUTS_DECISION_FAILURE.title)).toBeGreaterThanOrEqual(0))
        const failureShown = show.mock.invocationCallOrder[shownWith(OUTPUTS_DECISION_FAILURE.title)]

        await insertTestJobStatus(job.id, 'RUN-COMPLETE')
        act(() => result.current.attemptSubmit())
        await act(async () => result.current.confirmSubmit())
        await waitForPendingMutations()
        await waitFor(() =>
            expect(memoryRouter.asPath).toBe(Routes.studyReview({ orgSlug: org.slug, studyId: study.id })),
        )

        expect(show).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Decision submitted', 'data-toast-kind': 'success' }),
        )
        const successShown = show.mock.invocationCallOrder[shownWith('Decision submitted')]
        // Only onMutate hides notices here, so the last hide is the retry's own.
        expect(hide).toHaveBeenLastCalledWith(FAILURE_NOTIFICATION_ID)
        const retryHid = hide.mock.invocationCallOrder.at(-1)!
        expect(retryHid).toBeGreaterThan(failureShown)
        expect(retryHid).toBeLessThan(successShown)
    })
})

// The map name is what finds a draft saved before this page load, so both directions are checked against it.
describe('useOutputsDecision with a collaborative provider', () => {
    const renderWithDocument = (doc: Y.Doc) => {
        const provider = createFakeYjsProvider(doc)
        const published = provider as unknown as Parameters<
            ReturnType<typeof usePublishOutputsReviewFeedbackProvider>
        >[0]
        const ids = { orgSlug: 'openstax', studyId: faker.string.uuid(), jobId: faker.string.uuid() }
        const PublishProvider = () => {
            const publish = usePublishOutputsReviewFeedbackProvider()
            useEffect(() => publish(published), [publish])
            return null
        }
        const QueryWrapper = createTestQueryWrapper()
        const wrapper = ({ children }: { children: ReactNode }) => (
            <QueryWrapper>
                <OutputsReviewFeedbackProviderShare>
                    <PublishProvider />
                    {children}
                </OutputsReviewFeedbackProviderShare>
            </QueryWrapper>
        )
        const hook = renderHook(() => useOutputsDecision({ labName: LAB, decryptedFiles: [], ...ids }), { wrapper })
        act(() => provider.triggerSynced())
        return hook
    }

    it('restores the decision saved in the outputs review document', async () => {
        const doc = new Y.Doc()
        doc.getMap(OUTPUTS_DECISION_MAP_NAME).set('decision', 'share-feedback-only')

        const { result } = renderWithDocument(doc)

        await waitFor(() => expect(result.current.selected).toBe('share-feedback-only'))
    })

    it('writes the chosen decision into the outputs review document', () => {
        const doc = new Y.Doc()
        const { result } = renderWithDocument(doc)

        act(() => result.current.onSelect('share-outputs'))

        expect(result.current.selected).toBe('share-outputs')
        expect(doc.getMap(OUTPUTS_DECISION_MAP_NAME).get('decision')).toBe('share-outputs')
    })
})

describe('useOutputsDecision with a decidable job', () => {
    it('a double confirm records one decision and stays locked until the page leaves', async () => {
        memoryRouter.setCurrentUrl('/start')
        const { org: enclave } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study, job } = await insertTestStudyJobData({ org: enclave, jobStatus: 'RUN-COMPLETE' })
        const QueryWrapper = createTestQueryWrapper()
        const wrapper = ({ children }: { children: ReactNode }) => (
            <QueryWrapper>
                <OutputsReviewFeedbackProviderShare>{children}</OutputsReviewFeedbackProviderShare>
            </QueryWrapper>
        )
        const { result } = renderHook(
            () =>
                useOutputsDecision({
                    orgSlug: enclave.slug,
                    studyId: study.id,
                    jobId: job.id,
                    labName: LAB,
                    decryptedFiles: [],
                }),
            { wrapper },
        )

        act(() => result.current.onFeedbackChange(lexicalJson('Outputs look clean, no PII observed.')))
        act(() => result.current.onSelect('share-feedback-only'))
        act(() => result.current.attemptSubmit())

        // No render between the two calls, as with both clicks of a double-click.
        await act(async () => {
            result.current.confirmSubmit()
            result.current.confirmSubmit()
        })
        await waitForPendingMutations()

        await waitFor(() =>
            expect(memoryRouter.asPath).toBe(Routes.studyReview({ orgSlug: enclave.slug, studyId: study.id })),
        )
        const decisions = await db
            .selectFrom('studyReviewComment')
            .select('id')
            .where('studyId', '=', study.id)
            .where('reviewKind', '=', 'RESULTS')
            .execute()
        expect(decisions).toHaveLength(1)
        expect(notifications.show).not.toHaveBeenCalledWith(
            expect.objectContaining({ title: OUTPUTS_DECISION_FAILURE.title }),
        )
        expect(result.current.isSubmitting).toBe(true)
    })
})

// No editor publishes a provider in this harness, as in single-user editing, so there is nothing to persist to.
describe('useOutputsDecision without a collaborative provider', () => {
    it('still records the chosen option', () => {
        const { result } = renderDecision()

        act(() => result.current.onSelect('share-feedback-only'))

        expect(result.current.selected).toBe('share-feedback-only')
    })

    it('does not flag the decision merely because one was chosen', () => {
        const { result } = renderDecision()

        act(() => result.current.onSelect('share-outputs'))

        expect(result.current.decisionError).toBeUndefined()
        expect(result.current.feedbackError).toBeUndefined()
    })

    it('lets the reviewer change their mind', () => {
        const { result } = renderDecision()

        act(() => result.current.onSelect('share-outputs'))
        act(() => result.current.onSelect('share-feedback-only'))

        expect(result.current.selected).toBe('share-feedback-only')
    })
})
