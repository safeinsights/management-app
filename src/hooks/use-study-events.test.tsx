import { StrictMode, useEffect, type ReactNode } from 'react'
import { useAuth } from '@clerk/nextjs'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { memoryRouter } from 'next-router-mock'
import { useTanStackQuery } from '@/common'
import {
    act,
    advanceTimers,
    afterEach,
    beforeEach,
    createTestQueryClient,
    describe,
    emitStudyEvent,
    expect,
    faker,
    fakeTimeouts,
    it,
    QueryClientProvider,
    render,
    renderHook,
    restoreRealTimers,
    studyEventsChannels,
    vi,
    waitFor,
    waitForPendingQueries,
    type Mock,
} from '@/tests/unit.helpers'
import { queryKeys } from '@/lib/query-keys'
import { YjsWebsocketProvider, __resetSharedYjsWebsocketForTests } from '@/lib/realtime/yjs-websocket-context'
import { studyEventsDocName, type StudyEvent } from '@/lib/collaboration-documents'
import { StudyEventsProvider, useStudyEvents } from './use-study-events'

const routerRefresh = () => (memoryRouter as unknown as { refresh: Mock }).refresh

describe('StudyEventsProvider', () => {
    let studyId: string
    let jobId: string

    beforeEach(() => {
        __resetSharedYjsWebsocketForTests()
        studyId = faker.string.uuid()
        jobId = faker.string.uuid()
    })
    afterEach(restoreRealTimers)

    // Two active queries, one under the study and one under a job, counting their fetches, plus a
    // subscriber that records what reaches the page's listeners.
    const mount = ({
        singleUserEditing = false,
        activityFn,
    }: { singleUserEditing?: boolean; activityFn?: () => Promise<unknown> } = {}) => {
        const client = createTestQueryClient()
        const fetches = { study: 0, job: 0 }
        const received: StudyEvent[] = []
        const wrapper = ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={client}>
                <YjsWebsocketProvider singleUserEditing={singleUserEditing}>
                    <StudyEventsProvider studyId={studyId}>{children}</StudyEventsProvider>
                </YjsWebsocketProvider>
            </QueryClientProvider>
        )
        const view = renderHook(
            () => {
                useTanStackQuery({
                    queryKey: queryKeys.lastJob(studyId),
                    queryFn: async () => ++fetches.study,
                })
                useTanStackQuery({
                    queryKey: queryKeys.jobFileActivity(jobId, 'org'),
                    queryFn: activityFn ?? (async () => ++fetches.job),
                })
                const events = useStudyEvents()
                useEffect(() => events.subscribe((event) => received.push(event)), [events])
                return events.tabId
            },
            { wrapper },
        )
        return { ...view, fetches, received, client }
    }

    const mountConnected = async () => {
        const mounted = mount()
        await waitFor(() => expect(studyEventsChannels(studyId)).toHaveLength(1))
        await waitFor(() => expect(mounted.fetches).toEqual({ study: 1, job: 1 }))
        return mounted
    }

    it("refreshes the study's queries, the named job's queries and the server page on an event", async () => {
        const { fetches, received } = await mountConnected()

        act(() => emitStudyEvent({ studyId, jobId, change: 'job-status' }))

        await waitFor(() => expect(fetches).toEqual({ study: 2, job: 2 }))
        expect(routerRefresh()).toHaveBeenCalledOnce()
        expect(received).toEqual([{ type: 'study-changed', studyId, jobId, change: 'job-status' }])
    })

    it('leaves its own change alone but still tells the page listeners', async () => {
        const { result, fetches, received } = await mountConnected()

        act(() => emitStudyEvent({ studyId, jobId, change: 'code-review-submitted', originTabId: result.current }))

        expect(received).toHaveLength(1)
        expect(routerRefresh()).not.toHaveBeenCalled()
        expect(fetches).toEqual({ study: 1, job: 1 })
    })

    it("refreshes only the job's file activity on a file activity event from another tab", async () => {
        const { fetches, received, client } = await mountConnected()
        const encryptedFiles = queryKeys.jobEncryptedFiles(jobId, 'reviewer')
        client.setQueryData(encryptedFiles, [])

        act(() => emitStudyEvent({ studyId, jobId, change: 'job-file-activity' }))

        await waitFor(() => expect(fetches).toEqual({ study: 1, job: 2 }))
        expect(routerRefresh()).not.toHaveBeenCalled()
        expect(client.getQueryState(encryptedFiles)?.isInvalidated).toBe(false)
        expect(received).toEqual([{ type: 'study-changed', studyId, jobId, change: 'job-file-activity' }])
    })

    // Once the settling event's read and any follow-up have landed, the event under test has had
    // its chance to fetch too.
    const settleFileActivity = async (fetches: { study: number; job: number }) => {
        act(() => emitStudyEvent({ studyId, jobId, change: 'job-file-activity' }))
        await waitForPendingQueries()
        expect(fetches).toEqual({ study: 1, job: 2 })
    }

    it('leaves its own file activity event alone', async () => {
        const { result, fetches, received } = await mountConnected()

        act(() => emitStudyEvent({ studyId, jobId, change: 'job-file-activity', originTabId: result.current }))
        await settleFileActivity(fetches)

        expect(received).toHaveLength(2)
        expect(routerRefresh()).not.toHaveBeenCalled()
    })

    it('ignores a file activity event for another job', async () => {
        const { fetches, received } = await mountConnected()

        act(() => emitStudyEvent({ studyId, jobId: faker.string.uuid(), change: 'job-file-activity' }))
        await settleFileActivity(fetches)

        expect(received).toHaveLength(2)
        expect(routerRefresh()).not.toHaveBeenCalled()
    })

    it('reads the file activity again when the event arrives during its first load', async () => {
        let releaseFirst: (value: string) => void = () => {}
        const activityFn = vi
            .fn<() => Promise<string>>()
            .mockImplementationOnce(() => new Promise((resolve) => (releaseFirst = resolve)))
            .mockResolvedValue('fresh')
        const { client } = mount({ activityFn })
        await waitFor(() => expect(studyEventsChannels(studyId)).toHaveLength(1))
        await waitFor(() => expect(activityFn).toHaveBeenCalledOnce())

        act(() => emitStudyEvent({ studyId, jobId, change: 'job-file-activity' }))
        act(() => releaseFirst('stale'))

        await waitFor(() => expect(client.getQueryData(queryKeys.jobFileActivity(jobId, 'org'))).toBe('fresh'))
        expect(activityFn).toHaveBeenCalledTimes(2)
    })

    // The job query's first read waits for the test, so an event can land while it is in flight.
    const mountWithHeldActivity = async () => {
        let releaseFirst: (value: string) => void = () => {}
        const activityFn = vi
            .fn<() => Promise<string>>()
            .mockImplementationOnce(() => new Promise((resolve) => (releaseFirst = resolve)))
            .mockResolvedValue('fresh')
        const mounted = mount({ activityFn })
        await waitFor(() => expect(studyEventsChannels(studyId)).toHaveLength(1))
        await waitFor(() => expect(activityFn).toHaveBeenCalledOnce())
        const activity = () => mounted.client.getQueryData(queryKeys.jobFileActivity(jobId, 'org'))
        return { ...mounted, activity, release: () => act(() => releaseFirst('stale')) }
    }

    it('reads a job query again when a status event arrives during its first load', async () => {
        const { activity, release } = await mountWithHeldActivity()

        act(() => emitStudyEvent({ studyId, jobId, change: 'job-status' }))
        release()

        await waitFor(() => expect(activity()).toBe('fresh'))
        expect(routerRefresh()).toHaveBeenCalledOnce()
    })

    it('reads a job query again when a resync arrives during its first load', async () => {
        const { activity, release } = await mountWithHeldActivity()

        act(() => emitStudyEvent({ studyId, change: 'resync' }))
        release()

        await waitFor(() => expect(activity()).toBe('fresh'))
    })

    it('does not reject a download that joined a refetch when a status event arrives', async () => {
        let releaseRefetch: (value: string) => void = () => {}
        const activityFn = vi
            .fn<() => Promise<string>>()
            .mockResolvedValueOnce('first')
            .mockImplementationOnce(() => new Promise((resolve) => (releaseRefetch = resolve)))
            .mockResolvedValue('fresh')
        const { client } = mount({ activityFn })
        const queryKey = queryKeys.jobFileActivity(jobId, 'org')
        await waitFor(() => expect(studyEventsChannels(studyId)).toHaveLength(1))
        await waitFor(() => expect(client.getQueryData(queryKey)).toBe('first'))
        act(() => void client.refetchQueries({ queryKey }))
        await waitFor(() => expect(activityFn).toHaveBeenCalledTimes(2))
        const download = client.fetchQuery({ queryKey, queryFn: activityFn, staleTime: 0 })

        act(() => emitStudyEvent({ studyId, jobId, change: 'job-status' }))
        act(() => releaseRefetch('second'))

        await expect(download).resolves.toBe('second')
    })

    it('keeps one tab id across renders', async () => {
        const { result, rerender } = await mountConnected()
        const tabId = result.current
        rerender()
        expect(result.current).toBe(tabId)
    })

    it('re-reads the study and every job once on an editor resync, and tells the page listeners', async () => {
        const { fetches, received } = await mountConnected()

        act(() => emitStudyEvent({ studyId, change: 'resync' }))

        await waitFor(() => expect(fetches).toEqual({ study: 2, job: 2 }))
        expect(routerRefresh()).toHaveBeenCalledOnce()
        expect(received.map((event) => event.change)).toEqual(['resync'])
    })

    it('recovers on each later sync of the channel, and not on the first or a socket status alone', async () => {
        const { fetches, received } = await mountConnected()
        const channel = studyEventsChannels(studyId)[0]

        act(() => channel.__emit('status', { status: 'connected' }))
        // The page was just rendered, so the first handshake refetches nothing.
        act(() => channel.__emit('synced', { state: true }))
        expect(routerRefresh()).not.toHaveBeenCalled()
        expect(fetches).toEqual({ study: 1, job: 1 })

        // After a disconnect the provider syncs again, which is a recovery.
        act(() => channel.__emit('synced', { state: true }))
        await waitFor(() => expect(fetches).toEqual({ study: 2, job: 2 }))
        expect(routerRefresh()).toHaveBeenCalledOnce()
        // Both syncs reach the page listeners, which run the kick-out check.
        expect(received).toEqual([
            { type: 'study-changed', studyId, change: 'resync' },
            { type: 'study-changed', studyId, change: 'resync' },
        ])
    })

    it('recovers on the first sync of the new channel after a bfcache restore', async () => {
        const { fetches } = await mountConnected()
        act(() => studyEventsChannels(studyId)[0].__emit('synced', { state: true }))

        act(() => {
            window.dispatchEvent(new Event('pagehide'))
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        await waitFor(() => expect(studyEventsChannels(studyId)).toHaveLength(2))
        act(() => studyEventsChannels(studyId)[1].__emit('synced', { state: true }))

        await waitFor(() => expect(fetches).toEqual({ study: 2, job: 2 }))
        expect(routerRefresh()).toHaveBeenCalledOnce()
    })

    // The editor answers the channel's handshake as auth.ts does when it refuses one.
    const refuseChannel = (reason: string) => {
        const options = (HocuspocusProvider as unknown as { __ctor: Mock }).__ctor.mock.calls
            .map(([opts]) => opts as { name?: string; onAuthenticationFailed: (data: { reason: string }) => void })
            .find((opts) => opts.name === studyEventsDocName(studyId))
        if (!options) throw new Error(`no study events channel was created for study ${studyId}`)
        act(() => options.onAuthenticationFailed({ reason }))
    }

    it('retries a channel refused while the editor database was down, and refetches once it syncs', async () => {
        const { fetches } = await mountConnected()
        const channel = studyEventsChannels(studyId)[0] as unknown as { sendToken: Mock; startSync: Mock }
        fakeTimeouts()

        refuseChannel('INFRA_UNAVAILABLE: database unreachable')
        expect(channel.sendToken).not.toHaveBeenCalled()
        await advanceTimers(5000)
        expect(channel.sendToken).toHaveBeenCalledOnce()
        expect(channel.startSync).toHaveBeenCalledOnce()

        // Events sent while the channel was refused are lost, so its first sync is a recovery.
        act(() => studyEventsChannels(studyId)[0].__emit('synced', { state: true }))
        await waitFor(() => expect(fetches).toEqual({ study: 2, job: 2 }))
        expect(routerRefresh()).toHaveBeenCalledOnce()
    })

    it('does not retry a channel refused for lack of access', async () => {
        await mountConnected()
        const channel = studyEventsChannels(studyId)[0] as unknown as { sendToken: Mock }
        fakeTimeouts()

        refuseChannel('NO_MEMBERSHIP: not a member')
        await advanceTimers(5000)
        expect(channel.sendToken).not.toHaveBeenCalled()
    })

    // Strict Mode mounts, unmounts and remounts the layout in dev. A Close from the first provider
    // would reach the editor ahead of the second one's Auth and shut the room once it opened.
    it('attaches only the provider Strict Mode keeps', async () => {
        const client = createTestQueryClient()
        const Tree = ({ open }: { open: boolean }) => (
            <StrictMode>
                <QueryClientProvider client={client}>
                    <YjsWebsocketProvider>
                        {open ? <StudyEventsProvider studyId={studyId}>{null}</StudyEventsProvider> : null}
                    </YjsWebsocketProvider>
                </QueryClientProvider>
            </StrictMode>
        )
        const { rerender } = render(<Tree open={false} />)
        rerender(<Tree open />)

        const channels = () => studyEventsChannels(studyId) as unknown as { attach: Mock }[]
        await waitFor(() => expect(channels().at(-1)?.attach).toHaveBeenCalledOnce())
        expect(channels()).toHaveLength(2)
        expect(channels()[0].attach).not.toHaveBeenCalled()
    })

    it('keeps one channel when Clerk hands back a new getToken', async () => {
        const { rerender } = await mountConnected()
        ;(useAuth as Mock).mockReturnValue({ ...(useAuth as Mock)(), getToken: vi.fn(async () => 'token') })
        rerender()
        expect(studyEventsChannels(studyId)).toHaveLength(1)
    })

    it('opens no channel without a socket, and still gives the tab an id', async () => {
        const { result } = mount({ singleUserEditing: true })
        await waitFor(() => expect(result.current).toEqual(expect.any(String)))
        expect(studyEventsChannels(studyId)).toHaveLength(0)
    })
})
