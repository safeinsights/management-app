import type { ReactNode } from 'react'
import { vi } from 'vitest'
import {
    act,
    beforeEach,
    buildFeedback,
    captureStudyEvents,
    createTestQueryWrapper,
    db,
    describe,
    expect,
    insertTestJobStatus,
    insertTestStudyJobData,
    insertTestStudyOnly,
    it,
    mockSessionWithTestData,
    renderHook,
    waitFor,
    waitForPendingMutations,
    type Mock,
} from '@/tests/unit.helpers'
import { captureException } from '@sentry/nextjs'
import { memoryRouter } from 'next-router-mock'
import { notifications } from '@mantine/notifications'
import { Routes } from '@/lib/routes'
import { REVIEW_DECIDED_NOTIFICATION_ID } from '@/lib/review-decision'
import { isCodeUnderReviewStatus } from '@/lib/study-job-status'
import { useCodeReviewMutation, type SubmitCodeReviewArgs } from './use-code-review-mutation'
import { useStudyEvents } from '@/hooks/use-study-events'
import { STATUS_CHECK_FAILURE_TITLE, StudyKickOutProvider } from '@/hooks/use-study-status-on-reconnect'
import type { CodeReviewCriteria } from './use-code-review-evaluation-map'

vi.mock('@sentry/nextjs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@sentry/nextjs')>()
    return { ...actual, captureException: vi.fn() }
})

const validFeedback = buildFeedback(60)
const validCriteria: CodeReviewCriteria = {
    proposalAlignment: 'yes',
    agreementCompliance: 'yes',
    privacyProtection: 'yes',
}

const approval: SubmitCodeReviewArgs = { decision: 'approve', feedback: validFeedback, criteria: validCriteria }

const setApprovedStudyAndCodeSubmitted = async () => {
    const { user, org } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
    const { study, job } = await insertTestStudyJobData({
        org,
        researcherId: user.id,
        studyStatus: 'APPROVED',
        jobStatus: 'CODE-SUBMITTED',
    })
    await db.updateTable('study').set({ approvedAt: new Date() }).where('id', '=', study.id).execute()
    return { user, org, study, job }
}

// The code review page mounts the hook inside this provider, so a refused submit can ask the server
// whether the round is still open.
const kickOutWrapper = (studyId: string, orgSlug: string) => {
    const QueryWrapper = createTestQueryWrapper()
    const Wrapper = ({ children }: { children: ReactNode }) => (
        <QueryWrapper>
            <StudyKickOutProvider
                studyId={studyId}
                orgSlug={orgSlug}
                editableStatuses={[]}
                isEditable={({ latestJobStatus }) => isCodeUnderReviewStatus(latestJobStatus ?? undefined)}
                redirectTarget="studyReviewCode"
            >
                {children}
            </StudyKickOutProvider>
        </QueryWrapper>
    )
    return Wrapper
}

const toastsTitled = (title: string) =>
    (notifications.show as Mock).mock.calls.filter(([arg]) => (arg as { title?: string }).title === title)

describe('useCodeReviewMutation', () => {
    let tabId: string

    beforeEach(() => {
        // Rendered without the study layout, so every hook reads the context's default tab id.
        tabId = renderHook(() => useStudyEvents()).result.current.tabId
        memoryRouter.setCurrentUrl('/start')
        ;(notifications.show as Mock).mockClear()
    })

    it('approve publishes code-review-submitted and redirects to the code step', async () => {
        const { org, study, job } = await setApprovedStudyAndCodeSubmitted()
        const events = captureStudyEvents()

        const { result } = renderHook(() => useCodeReviewMutation({ studyId: study.id, orgSlug: org.slug }), {
            wrapper: createTestQueryWrapper(),
        })

        await act(async () => {
            result.current.submitReview(approval)
        })
        // The lock has to still be on once the action has resolved.
        await waitFor(() => {
            expect(events.events).toHaveLength(1)
            expect(result.current.isSubmitting).toBe(true)
        })
        const approved = await db
            .selectFrom('jobStatusChange')
            .select('id')
            .where('studyJobId', '=', job.id)
            .where('status', '=', 'CODE-APPROVED')
            .executeTakeFirst()
        expect(approved).toBeDefined()

        // One event, the decision, from the action's transaction; its own transitions stay quiet.
        expect(events.events[0]).toMatchObject({
            studyId: study.id,
            jobId: job.id,
            change: 'code-review-submitted',
            submittedBy: { name: expect.stringMatching(/.+/) },
            originTabId: tabId,
        })

        // Bare /review resolves an approved study forward to the outputs step.
        await waitFor(() =>
            expect(memoryRouter.asPath).toBe(Routes.studyReviewCode({ orgSlug: org.slug, studyId: study.id })),
        )
    })

    it('needs-clarification publishes one event and requests code changes, leaving the proposal approved', async () => {
        const { org, study, job } = await setApprovedStudyAndCodeSubmitted()
        const events = captureStudyEvents()

        const { result } = renderHook(() => useCodeReviewMutation({ studyId: study.id, orgSlug: org.slug }), {
            wrapper: createTestQueryWrapper(),
        })

        await act(async () => {
            result.current.submitReview({
                decision: 'needs-clarification',
                feedback: validFeedback,
                criteria: validCriteria,
            })
        })
        await waitFor(() => {
            expect(events.events).toHaveLength(1)
            expect(result.current.isSubmitting).toBe(true)
        })

        const jobChangesRequested = await db
            .selectFrom('jobStatusChange')
            .select('id')
            .where('studyJobId', '=', job.id)
            .where('status', '=', 'CODE-CHANGES-REQUESTED')
            .executeTakeFirst()
        expect(jobChangesRequested).toBeTruthy()
        const updated = await db
            .selectFrom('study')
            .select('status')
            .where('id', '=', study.id)
            .executeTakeFirstOrThrow()
        expect(updated.status).toBe('APPROVED')
    })

    it('action error: no navigation, no event', async () => {
        const { org, study } = await setApprovedStudyAndCodeSubmitted()
        const events = captureStudyEvents()

        const { result } = renderHook(() => useCodeReviewMutation({ studyId: study.id, orgSlug: org.slug }), {
            wrapper: createTestQueryWrapper(),
        })

        await act(async () => {
            result.current.submitReview({ ...approval, feedback: '' })
        })
        await waitFor(() => expect(notifications.show).toHaveBeenCalled())

        const errorCall = (notifications.show as Mock).mock.calls.find(
            ([arg]) => arg && (arg as { title?: string }).title === 'Decision could not be submitted',
        )
        expect(errorCall).toBeDefined()
        // A refusal reaches the reviewer verbatim, so it must not arrive wearing an "Error:" prefix.
        expect((errorCall?.[0] as { message?: string }).message).not.toMatch(/^Error:/)
        expect(events.events).toEqual([])
        expect(memoryRouter.asPath).toBe('/start')
    })

    it('a double submit records one decision and shows no failure toast', async () => {
        const { org, study } = await setApprovedStudyAndCodeSubmitted()
        const events = captureStudyEvents()

        const { result } = renderHook(() => useCodeReviewMutation({ studyId: study.id, orgSlug: org.slug }), {
            wrapper: createTestQueryWrapper(),
        })

        // No render between the two calls, as with both clicks of a double-click.
        await act(async () => {
            result.current.submitReview(approval)
            result.current.submitReview(approval)
        })
        await waitForPendingMutations()

        const decisions = await db
            .selectFrom('studyReviewComment')
            .select('id')
            .where('studyId', '=', study.id)
            .where('entryType', '=', 'DECISION')
            .execute()
        expect(decisions).toHaveLength(1)
        expect(notifications.show).not.toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Decision could not be submitted' }),
        )
        expect(events.events).toHaveLength(1)
    })

    it('a failed submit lets the reviewer try again', async () => {
        const { org, study } = await setApprovedStudyAndCodeSubmitted()

        const { result } = renderHook(() => useCodeReviewMutation({ studyId: study.id, orgSlug: org.slug }), {
            wrapper: createTestQueryWrapper(),
        })

        await act(async () => {
            result.current.submitReview({ ...approval, feedback: '' })
        })
        await waitForPendingMutations()
        expect(notifications.show).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Decision could not be submitted' }),
        )

        await act(async () => {
            result.current.submitReview(approval)
        })
        await waitFor(() =>
            expect(notifications.show).toHaveBeenCalledWith(expect.objectContaining({ title: 'Decision submitted' })),
        )
    })

    it('a refused submit on a decided round closes the page with the decided notice', async () => {
        const { org, study, job } = await setApprovedStudyAndCodeSubmitted()
        const events = captureStudyEvents()
        // Decided elsewhere after this tab opened, so the claim refuses the stale submit.
        await insertTestJobStatus(job.id, 'CODE-APPROVED', { userId: study.researcherId })

        const { result } = renderHook(() => useCodeReviewMutation({ studyId: study.id, orgSlug: org.slug }), {
            wrapper: kickOutWrapper(study.id, org.slug),
        })

        await act(async () => {
            result.current.submitReview(approval)
        })
        await waitForPendingMutations()

        expect(notifications.show).toHaveBeenCalledWith(
            expect.objectContaining({
                id: REVIEW_DECIDED_NOTIFICATION_ID,
                'data-toast-kind': 'info',
                title: 'Decision submitted',
                message:
                    'A decision has already been submitted for this review. No further edits are allowed at this point.',
            }),
        )
        expect(notifications.show).not.toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Decision could not be submitted' }),
        )
        expect(memoryRouter.asPath).toBe(Routes.studyReviewCode({ orgSlug: org.slug, studyId: study.id }))
        expect(events.events).toEqual([])
        expect(captureException).not.toHaveBeenCalled()
    })

    it('a failure while the round is open still offers Try again', async () => {
        const { org, study } = await setApprovedStudyAndCodeSubmitted()

        const { result } = renderHook(() => useCodeReviewMutation({ studyId: study.id, orgSlug: org.slug }), {
            wrapper: kickOutWrapper(study.id, org.slug),
        })

        await act(async () => {
            result.current.submitReview({ ...approval, feedback: '' })
        })
        await waitForPendingMutations()

        expect(notifications.show).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'Decision could not be submitted',
                message: 'Your work is saved. Try again.',
            }),
        )
        expect(notifications.show).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Decision submitted' }))
        expect(memoryRouter.asPath).toBe('/start')
        expect(captureException).toHaveBeenCalledTimes(1)
    })

    it('a failed status check after a failed submit shows one generic failure and stays', async () => {
        const { org } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
        // Another org's study, so both the submit and the status check are refused.
        const { study } = await insertTestStudyOnly()

        const { result } = renderHook(() => useCodeReviewMutation({ studyId: study.id, orgSlug: org.slug }), {
            wrapper: kickOutWrapper(study.id, org.slug),
        })

        await act(async () => {
            result.current.submitReview(approval)
        })
        await waitForPendingMutations()

        expect(toastsTitled('Decision could not be submitted')).toHaveLength(1)
        expect(notifications.show).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Decision submitted' }))
        expect(notifications.show).not.toHaveBeenCalledWith(
            expect.objectContaining({ title: STATUS_CHECK_FAILURE_TITLE }),
        )
        expect(memoryRouter.asPath).toBe('/start')
    })
})
