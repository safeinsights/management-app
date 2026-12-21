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
    insertTestStudyJobData,
    insertTestStudyOnly,
    it,
    mockSessionWithTestData,
    renderHook,
    setTestStudyStatus,
    waitFor,
    waitForPendingMutations,
    type Mock,
} from '@/tests/unit.helpers'
import { memoryRouter } from 'next-router-mock'
import { notifications } from '@mantine/notifications'
import { Routes } from '@/lib/routes'
import { REVIEW_DECIDED_NOTIFICATION_ID } from '@/lib/review-decision'
import { useProposalReviewMutation } from './use-proposal-review-mutation'
import { useStudyEvents } from '@/hooks/use-study-events'
import { STATUS_CHECK_FAILURE_TITLE, StudyKickOutProvider } from '@/hooks/use-study-status-on-reconnect'
import { captureException } from '@sentry/nextjs'

vi.mock('@sentry/nextjs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@sentry/nextjs')>()
    return { ...actual, captureException: vi.fn() }
})

const validFeedback = buildFeedback(60)
const REVIEW_VERSION = 1

// The proposal review page mounts the hook inside this provider, so a refused submit can ask the
// server whether the round is still open.
const kickOutWrapper = (studyId: string, orgSlug: string) => {
    const QueryWrapper = createTestQueryWrapper()
    const Wrapper = ({ children }: { children: ReactNode }) => (
        <QueryWrapper>
            <StudyKickOutProvider
                studyId={studyId}
                orgSlug={orgSlug}
                editableStatuses={['PENDING-REVIEW']}
                redirectTarget="studyReview"
            >
                {children}
            </StudyKickOutProvider>
        </QueryWrapper>
    )
    return Wrapper
}

const setPendingReviewStudy = async () => {
    const { user, org } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
    const { study } = await insertTestStudyJobData({ org, researcherId: user.id, studyStatus: 'PENDING-REVIEW' })
    return { org, study }
}

describe('useProposalReviewMutation', () => {
    let tabId: string

    beforeEach(() => {
        // Rendered without the study layout, so every hook reads the context's default tab id.
        tabId = renderHook(() => useStudyEvents()).result.current.tabId
        memoryRouter.setCurrentUrl('/start')
        ;(notifications.show as Mock).mockClear()
    })

    it('approve decision publishes its event from the server and navigates', async () => {
        const { user, org } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'PENDING-REVIEW',
            jobStatus: 'CODE-SUBMITTED',
        })
        const events = captureStudyEvents()

        const { result } = renderHook(
            () =>
                useProposalReviewMutation({
                    studyId: study.id,
                    orgSlug: org.slug,
                    reviewVersion: REVIEW_VERSION,
                }),
            { wrapper: createTestQueryWrapper() },
        )

        await act(async () => {
            result.current.submitReview({ decision: 'approve', feedback: validFeedback })
        })
        // Status lands only once the action has resolved. isSubmitting is also true while the
        // request is in flight, so the lock has to still be on after that write.
        await waitFor(async () => {
            const updated = await db
                .selectFrom('study')
                .select('status')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(updated.status).toBe('APPROVED')
            expect(result.current.isSubmitting).toBe(true)
        })

        expect(events.events).toHaveLength(1)
        // One event, the decision, from the action's transaction.
        expect(events.events[0]).toMatchObject({
            studyId: study.id,
            change: 'proposal-review-submitted',
            submittedBy: { name: expect.stringMatching(/.+/) },
            originTabId: tabId,
        })

        expect(notifications.show).toHaveBeenCalledWith(
            expect.objectContaining({ 'data-toast-kind': 'success', title: 'Decision submitted' }),
        )

        await waitFor(() =>
            expect(memoryRouter.asPath).toBe(Routes.studyReview({ orgSlug: org.slug, studyId: study.id })),
        )
    })

    it.each([
        { decision: 'needs-clarification' as const, expectedStatus: 'CHANGE-REQUESTED' as const },
        { decision: 'reject' as const, expectedStatus: 'REJECTED' as const },
    ])('$decision decision publishes with the same wiring', async ({ decision, expectedStatus }) => {
        const { user, org } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'PENDING-REVIEW',
            jobStatus: 'CODE-SUBMITTED',
        })
        const events = captureStudyEvents()
        const reviewUrl = Routes.studyReview({ orgSlug: org.slug, studyId: study.id })
        memoryRouter.setCurrentUrl(reviewUrl)
        const refresh = (memoryRouter as unknown as { refresh: Mock }).refresh

        const { result } = renderHook(
            () =>
                useProposalReviewMutation({
                    studyId: study.id,
                    orgSlug: org.slug,
                    reviewVersion: REVIEW_VERSION,
                }),
            { wrapper: createTestQueryWrapper() },
        )

        await act(async () => {
            result.current.submitReview({ decision, feedback: validFeedback })
        })
        await waitFor(async () => {
            const updated = await db
                .selectFrom('study')
                .select('status')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(updated.status).toBe(expectedStatus)
            expect(result.current.isSubmitting).toBe(true)
            expect(events.events).toHaveLength(1)
        })

        // One event, the decision, from the action's transaction.
        expect(events.events[0]).toMatchObject({
            studyId: study.id,
            change: 'proposal-review-submitted',
            submittedBy: { name: expect.stringMatching(/.+/) },
            originTabId: tabId,
        })
        // The editable screen is already this URL, so push alone would leave the locked form mounted.
        expect(refresh).toHaveBeenCalledTimes(1)
    })

    it('action error: no navigation, no event', async () => {
        const { user, org } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'PENDING-REVIEW',
            jobStatus: 'CODE-SUBMITTED',
        })
        const events = captureStudyEvents()

        const { result } = renderHook(
            () =>
                useProposalReviewMutation({
                    studyId: study.id,
                    orgSlug: org.slug,
                    reviewVersion: REVIEW_VERSION,
                }),
            { wrapper: createTestQueryWrapper() },
        )

        await act(async () => {
            result.current.submitReview({ decision: 'approve', feedback: '' })
        })
        await waitFor(() => expect(notifications.show).toHaveBeenCalled())

        const errorCall = (notifications.show as Mock).mock.calls.find(
            ([arg]) => arg && (arg as { title?: string }).title === 'Decision could not be submitted',
        )
        expect(errorCall).toBeDefined()
        expect(errorCall![0]).toMatchObject({ message: 'Your work is saved. Try again.' })
        expect(events.events).toEqual([])
        expect(memoryRouter.asPath).toBe('/start')

        const after = await db.selectFrom('study').select('status').where('id', '=', study.id).executeTakeFirstOrThrow()
        expect(after.status).toBe('PENDING-REVIEW')
    })

    it('fires the caller-supplied onError callback alongside the hook-level one', async () => {
        const { user, org } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'PENDING-REVIEW',
            jobStatus: 'CODE-SUBMITTED',
        })

        const callerOnError = vi.fn()

        const { result } = renderHook(
            () =>
                useProposalReviewMutation({
                    studyId: study.id,
                    orgSlug: org.slug,
                    reviewVersion: REVIEW_VERSION,
                }),
            { wrapper: createTestQueryWrapper() },
        )

        await act(async () => {
            result.current.submitReview({ decision: 'approve', feedback: '' }, { onError: callerOnError })
        })
        await waitFor(() => expect(notifications.show).toHaveBeenCalled())

        expect(callerOnError).toHaveBeenCalledTimes(1)
    })

    it('a double submit records one decision and shows no failure toast', async () => {
        const { org, study } = await setPendingReviewStudy()
        const events = captureStudyEvents()

        const { result } = renderHook(
            () =>
                useProposalReviewMutation({
                    studyId: study.id,
                    orgSlug: org.slug,
                    reviewVersion: REVIEW_VERSION,
                }),
            { wrapper: createTestQueryWrapper() },
        )

        // No render between the two calls, as with both clicks of a double-click.
        await act(async () => {
            result.current.submitReview({ decision: 'approve', feedback: validFeedback })
            result.current.submitReview({ decision: 'approve', feedback: validFeedback })
        })
        await waitForPendingMutations()

        const feedbackEntries = await db
            .selectFrom('studyProposalComment')
            .select('id')
            .where('studyId', '=', study.id)
            .where('entryType', '=', 'REVIEWER-FEEDBACK')
            .execute()
        expect(feedbackEntries).toHaveLength(1)
        expect(notifications.show).not.toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Decision could not be submitted' }),
        )
        expect(events.events).toHaveLength(1)
    })

    it('a failed submit lets the reviewer try again', async () => {
        const { org, study } = await setPendingReviewStudy()

        const { result } = renderHook(
            () =>
                useProposalReviewMutation({
                    studyId: study.id,
                    orgSlug: org.slug,
                    reviewVersion: REVIEW_VERSION,
                }),
            { wrapper: createTestQueryWrapper() },
        )

        await act(async () => {
            result.current.submitReview({ decision: 'reject', feedback: '' })
        })
        await waitForPendingMutations()
        expect(notifications.show).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Decision could not be submitted' }),
        )

        await act(async () => {
            result.current.submitReview({ decision: 'reject', feedback: validFeedback })
        })
        await waitFor(async () => {
            const updated = await db
                .selectFrom('study')
                .select('status')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(updated.status).toBe('REJECTED')
        })
    })

    it('a refused submit on a decided proposal closes the page with the decided notice', async () => {
        const { org, study } = await setPendingReviewStudy()
        // Decided elsewhere after this tab opened.
        await setTestStudyStatus(study.id, 'APPROVED')
        const events = captureStudyEvents()

        const { result } = renderHook(
            () => useProposalReviewMutation({ studyId: study.id, orgSlug: org.slug, reviewVersion: REVIEW_VERSION }),
            { wrapper: kickOutWrapper(study.id, org.slug) },
        )

        await act(async () => {
            result.current.submitReview({ decision: 'approve', feedback: validFeedback })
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
        expect(memoryRouter.asPath).toBe(Routes.studyReview({ orgSlug: org.slug, studyId: study.id }))
        expect(events.events).toEqual([])
        expect(captureException).not.toHaveBeenCalled()
    })

    it('a failure while the proposal round is open still offers Try again', async () => {
        const { org, study } = await setPendingReviewStudy()

        const { result } = renderHook(
            () => useProposalReviewMutation({ studyId: study.id, orgSlug: org.slug, reviewVersion: REVIEW_VERSION }),
            { wrapper: kickOutWrapper(study.id, org.slug) },
        )

        await act(async () => {
            result.current.submitReview({ decision: 'approve', feedback: '' })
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

    it('a failed status check after a failed proposal submit shows one generic failure and stays', async () => {
        const { org } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
        // Another org's study, so both the submit and the status check are refused.
        const { study } = await insertTestStudyOnly()

        const { result } = renderHook(
            () => useProposalReviewMutation({ studyId: study.id, orgSlug: org.slug, reviewVersion: REVIEW_VERSION }),
            { wrapper: kickOutWrapper(study.id, org.slug) },
        )

        await act(async () => {
            result.current.submitReview({ decision: 'approve', feedback: validFeedback })
        })
        await waitForPendingMutations()

        const failureToasts = (notifications.show as Mock).mock.calls.filter(
            ([arg]) => (arg as { title?: string }).title === 'Decision could not be submitted',
        )
        expect(failureToasts).toHaveLength(1)
        expect(notifications.show).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Decision submitted' }))
        expect(notifications.show).not.toHaveBeenCalledWith(
            expect.objectContaining({ title: STATUS_CHECK_FAILURE_TITLE }),
        )
        expect(memoryRouter.asPath).toBe('/start')
    })
})
