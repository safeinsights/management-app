import {
    createTestQueryClient,
    createTestQueryWrapper,
    db,
    describe,
    expect,
    faker,
    insertTestOrg,
    insertTestStudyJobData,
    insertTestStudyOnly,
    it,
    type Mock,
    mockDualRoleSessionWithTestData,
    mockSessionWithTestData,
    render,
    renderWithProviders,
    waitFor,
} from '@/tests/unit.helpers'
import { vi } from 'vitest'
import { captureException } from '@sentry/nextjs'
import { useParams } from 'next/navigation'
import logger from '@/lib/logger'
import { MarkStudyOpened } from './mark-study-opened'
import { queryKeys } from '@/lib/query-keys'

vi.mock('@sentry/nextjs', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sentry/nextjs')>()),
    captureException: vi.fn(),
    // Called by Action when it has a session, and on a failure (OTTER-842).
    setUser: vi.fn(),
    setTag: vi.fn(),
    flush: vi.fn().mockResolvedValue(true),
}))

const onRoute = (params: { orgSlug: string; studyId?: string }) => (useParams as Mock).mockReturnValue(params)

const openedAt = async (studyId: string, userId: string) =>
    (
        await db
            .selectFrom('studyLastOpened')
            .select('openedAt')
            .where('studyId', '=', studyId)
            .where('userId', '=', userId)
            .executeTakeFirst()
    )?.openedAt

// The action's guards are covered in study.actions.test.ts. What only the leaf can show is that
// entering and leaving the study both write the stamp.
describe('MarkStudyOpened', () => {
    it('records the visit on entering and again on leaving the study', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id })
        onRoute({ orgSlug: org.slug, studyId: study.id })

        const { unmount } = renderWithProviders(<MarkStudyOpened />)
        await waitFor(async () => expect(await openedAt(study.id, user.id)).toBeInstanceOf(Date))
        const entered = (await openedAt(study.id, user.id))!

        unmount()

        await waitFor(async () =>
            expect((await openedAt(study.id, user.id))!.getTime()).toBeGreaterThan(entered.getTime()),
        )
    })

    // It lives in the app shell, which stays mounted while the route moves between studies.
    it('stamps the study left and the study entered when the route changes', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study: first } = await insertTestStudyJobData({ org, researcherId: user.id })
        const { study: second } = await insertTestStudyJobData({ org, researcherId: user.id })
        const queryClient = createTestQueryClient()
        onRoute({ orgSlug: org.slug, studyId: first.id })

        const { rerender, unmount } = render(<MarkStudyOpened />, { wrapper: createTestQueryWrapper({ queryClient }) })
        await waitFor(async () => expect(await openedAt(first.id, user.id)).toBeInstanceOf(Date))
        const entered = (await openedAt(first.id, user.id))!

        onRoute({ orgSlug: org.slug, studyId: second.id })
        rerender(<MarkStudyOpened />)

        await waitFor(async () => {
            expect((await openedAt(first.id, user.id))!.getTime()).toBeGreaterThan(entered.getTime())
            expect(await openedAt(second.id, user.id)).toBeInstanceOf(Date)
        })
        unmount()
        await waitFor(() => expect(queryClient.isMutating()).toBe(0))
    })

    // OTTER-1078: the route's org is the side the visit is for, so moving to the study's other side
    // leaves one side and enters the other.
    it('stamps each side of the study under its own org when the route switches sides', async () => {
        const { user, labOrg, enclaveOrg } = await mockDualRoleSessionWithTestData()
        const { study } = await insertTestStudyOnly({
            org: enclaveOrg,
            submittedByOrg: labOrg,
            researcherId: user.id,
            status: 'PENDING-REVIEW',
        })
        const sideOpenedAt = async (orgId: string) =>
            (
                await db
                    .selectFrom('studyLastOpened')
                    .select('openedAt')
                    .where('studyId', '=', study.id)
                    .where('userId', '=', user.id)
                    .where('orgId', '=', orgId)
                    .executeTakeFirst()
            )?.openedAt
        const queryClient = createTestQueryClient()
        onRoute({ orgSlug: enclaveOrg.slug, studyId: study.id })

        const { rerender, unmount } = render(<MarkStudyOpened />, { wrapper: createTestQueryWrapper({ queryClient }) })
        await waitFor(async () => expect(await sideOpenedAt(enclaveOrg.id)).toBeInstanceOf(Date))
        const entered = (await sideOpenedAt(enclaveOrg.id))!
        expect(await sideOpenedAt(labOrg.id)).toBeUndefined()

        onRoute({ orgSlug: labOrg.slug, studyId: study.id })
        rerender(<MarkStudyOpened />)

        await waitFor(async () => {
            expect((await sideOpenedAt(enclaveOrg.id))!.getTime()).toBeGreaterThan(entered.getTime())
            expect(await sideOpenedAt(labOrg.id)).toBeInstanceOf(Date)
        })
        unmount()
        await waitFor(() => expect(queryClient.isMutating()).toBe(0))
    })

    it('writes nothing on a route outside a study', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id })
        const queryClient = createTestQueryClient()
        onRoute({ orgSlug: org.slug })

        const { unmount } = renderWithProviders(<MarkStudyOpened />, { queryClient })
        unmount()

        expect(queryClient.getMutationCache().getAll()).toHaveLength(0)
        expect(await openedAt(study.id, user.id)).toBeUndefined()
    })

    // Held until reconnect, the leave stamp would land late and mark as seen what changed meanwhile.
    it('writes the leave stamp while offline instead of holding it for reconnect', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id })
        const queryClient = createTestQueryClient()
        onRoute({ orgSlug: org.slug, studyId: study.id })

        const { unmount } = renderWithProviders(<MarkStudyOpened />, { queryClient })
        await waitFor(async () => expect(await openedAt(study.id, user.id)).toBeInstanceOf(Date))
        const entered = (await openedAt(study.id, user.id))!

        window.dispatchEvent(new Event('offline'))
        unmount()

        await waitFor(async () =>
            expect((await openedAt(study.id, user.id))!.getTime()).toBeGreaterThan(entered.getTime()),
        )
        expect(queryClient.getMutationCache().getAll()).not.toContainEqual(
            expect.objectContaining({ state: expect.objectContaining({ isPaused: true }) }),
        )
        window.dispatchEvent(new Event('online'))
    })

    // Without this the dashboard and the side nav can show a dot for the study just left. Leaving
    // skips the nav: the dashboard it lands on patches its own dot.
    it('invalidates the tables on both stamps and the side nav on entering only', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id })
        const queryClient = createTestQueryClient()
        const tableKeys = [queryKeys.researcherOrgStudies(org.slug), queryKeys.reviewerUserStudies(user.id)]
        const navKey = queryKeys.navUnread(user.id)
        const prime = () => {
            tableKeys.forEach((key) => queryClient.setQueryData(key, []))
            queryClient.setQueryData(navKey, { myStudies: { researcher: true, reviewer: false }, orgSlugs: [] })
        }
        const isInvalidated = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated
        prime()
        onRoute({ orgSlug: org.slug, studyId: study.id })

        const { unmount } = renderWithProviders(<MarkStudyOpened />, { queryClient })
        await waitFor(() => [...tableKeys, navKey].forEach((key) => expect(isInvalidated(key)).toBe(true)))
        await waitFor(() => expect(queryClient.isMutating()).toBe(0))

        prime()
        unmount()
        await waitFor(() => tableKeys.forEach((key) => expect(isInvalidated(key)).toBe(true)))
        await waitFor(() => expect(queryClient.isMutating()).toBe(0))
        expect(isInvalidated(navKey)).toBe(false)
    })

    // Otherwise a stamp that always fails leaves every dot lit with no trace.
    it('reports a failed stamp to Sentry', async () => {
        const { org } = await mockSessionWithTestData({ orgType: 'lab' })
        const queryClient = createTestQueryClient()
        onRoute({ orgSlug: org.slug, studyId: faker.string.uuid() })

        const { unmount } = renderWithProviders(<MarkStudyOpened />, { queryClient })

        await waitFor(() => expect(captureException).toHaveBeenCalledWith(expect.any(Error)))
        unmount()
        await waitFor(() => expect(queryClient.isMutating()).toBe(0))
    })

    // OTTER-878: the page tells this user "Study was not found"; the refusal is no exception.
    it('does not report a stamp refused for a study of another lab', async () => {
        vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
        const { org } = await mockSessionWithTestData({ orgType: 'lab' })
        const enclave = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
        const otherLab = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
        const { study } = await insertTestStudyJobData({ org: enclave, submittedByOrg: otherLab })
        const queryClient = createTestQueryClient()
        onRoute({ orgSlug: org.slug, studyId: study.id })

        const { unmount } = renderWithProviders(<MarkStudyOpened />, { queryClient })
        unmount()

        await waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(2))
        await waitFor(() => expect(queryClient.isMutating()).toBe(0))
        expect(captureException).not.toHaveBeenCalled()
    })
})
