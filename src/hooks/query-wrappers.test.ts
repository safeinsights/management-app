import {
    act,
    beforeEach,
    createTestQueryClient,
    createTestQueryWrapper,
    describe,
    expect,
    it,
    renderHook,
    vi,
    waitFor,
} from '@/tests/unit.helpers'
import { invalidateAfterReads, useQuery, useMutation } from './query-wrappers'
import { type ActionResponse } from '@/lib/types'
import { queryKeys } from '@/lib/query-keys'

describe('Query Wrappers', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    describe('useQuery', () => {
        it('should handle error when API response has error property', async () => {
            const errorMessage = 'Something went wrong'
            const mockQueryFn = vi.fn().mockResolvedValue({ error: errorMessage } as ActionResponse<unknown>)

            const { result } = renderHook(
                () =>
                    useQuery({
                        queryKey: queryKeys.study('test-error'),
                        queryFn: mockQueryFn,
                    }),
                { wrapper: createTestQueryWrapper() },
            )

            await waitFor(() => expect(result.current.isError).toBe(true))
        })

        it('should return raw data when response is not ActionResponse format', async () => {
            const mockData = { id: 1, name: 'test' }
            const mockQueryFn = (): Promise<typeof mockData> => Promise.resolve(mockData)

            const { result } = renderHook(
                () =>
                    useQuery({
                        queryKey: queryKeys.study('test-raw'),
                        queryFn: mockQueryFn,
                    }),
                { wrapper: createTestQueryWrapper() },
            )

            await waitFor(() => expect(result.current.isSuccess).toBe(true))

            expect(result.current.data).toEqual(mockData)
            if (result.current.data) {
                expect(result.current.data.id).toBe(1)
                expect(result.current.data.name).toBe('test')
            }
        })

        it('should pass through objects with data property that are not error responses', async () => {
            const mockData = { data: 'some data', status: 'success', someOtherProp: true }
            const mockQueryFn = (): Promise<typeof mockData> => Promise.resolve(mockData)

            const { result } = renderHook(
                () =>
                    useQuery({
                        queryKey: queryKeys.study('test-complex'),
                        queryFn: mockQueryFn,
                    }),
                { wrapper: createTestQueryWrapper() },
            )

            await waitFor(() => expect(result.current.isSuccess).toBe(true))

            expect(result.current.data).toEqual(mockData)
        })
    })

    describe('useMutation', () => {
        it('should handle error when API response has error property', async () => {
            const errorMessage = 'Mutation failed'
            const mockMutationFn = vi.fn().mockResolvedValue({ error: errorMessage } as ActionResponse<unknown>)

            const { result } = renderHook(
                () =>
                    useMutation({
                        mutationFn: mockMutationFn,
                    }),
                { wrapper: createTestQueryWrapper() },
            )

            result.current.mutate('test-input')

            await waitFor(() => expect(result.current.isError).toBe(true))
        })

        it('should return raw data when response is not ActionResponse format', async () => {
            const mockData = { success: true }
            const mockMutationFn = vi.fn().mockResolvedValue(mockData)

            const { result } = renderHook(
                () =>
                    useMutation({
                        mutationFn: mockMutationFn,
                    }),
                { wrapper: createTestQueryWrapper() },
            )

            result.current.mutate('test-input')

            await waitFor(() => expect(result.current.isSuccess).toBe(true))

            expect(result.current.data).toEqual(mockData)
        })
    })

    describe('useMutation invalidates', () => {
        const key = queryKeys.study('invalidated')

        // A query whose second and later fetches wait until the test releases them, so the test can
        // see what the mutation does while the refetch is still in flight.
        const setup = (mutationFn: () => Promise<ActionResponse<string>>) => {
            const order: string[] = []
            let release = () => {}
            let fetches = 0
            const queryFn = () => {
                fetches++
                if (fetches === 1) return Promise.resolve('first')
                order.push('refetch started')
                return new Promise<string>((resolve) => {
                    release = () => {
                        order.push('refetch done')
                        resolve('second')
                    }
                })
            }
            const onSettled = vi.fn()
            const { result } = renderHook(
                () => ({
                    query: useQuery({ queryKey: key, queryFn }),
                    mutation: useMutation<string, void>({
                        mutationFn,
                        invalidates: () => [key],
                        onSuccess: () => void order.push('onSuccess'),
                        onError: () => void order.push('onError'),
                        onSettled,
                    }),
                }),
                { wrapper: createTestQueryWrapper({ queryClient: createTestQueryClient() }) },
            )
            return { result, order, onSettled, release: () => release() }
        }

        it('refetches an active query before the caller onSuccess runs, and stays pending until then', async () => {
            const { result, order, onSettled, release } = setup(() => Promise.resolve('saved'))
            await waitFor(() => expect(result.current.query.data).toBe('first'))

            act(() => result.current.mutation.mutate())
            await waitFor(() => expect(order).toEqual(['refetch started']))
            expect(result.current.mutation.isPending).toBe(true)

            act(() => release())
            await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true))
            expect(order).toEqual(['refetch started', 'refetch done', 'onSuccess'])
            expect(result.current.query.data).toBe('second')
            expect(onSettled).toHaveBeenCalledOnce()
        })

        it('refetches on a failed write too, without holding the caller onError until it ends', async () => {
            const { result, order, onSettled, release } = setup(() => Promise.resolve({ error: 'nope' }))
            await waitFor(() => expect(result.current.query.data).toBe('first'))

            act(() => result.current.mutation.mutate())
            await waitFor(() => expect(result.current.mutation.isError).toBe(true))
            expect(order).toEqual(['refetch started', 'onError'])
            expect(onSettled).toHaveBeenCalledOnce()

            act(() => release())
            await waitFor(() => expect(result.current.query.data).toBe('second'))
        })

        it('runs the caller onSuccess without waiting for the refetch when awaitInvalidation is false', async () => {
            const order: string[] = []
            let fetches = 0
            const queryFn = () => {
                fetches++
                if (fetches === 1) return Promise.resolve('first')
                order.push('refetch started')
                return new Promise<string>(() => {})
            }
            const { result } = renderHook(
                () => ({
                    query: useQuery({ queryKey: key, queryFn }),
                    mutation: useMutation<string, void>({
                        mutationFn: () => Promise.resolve('saved'),
                        invalidates: () => [key],
                        awaitInvalidation: false,
                        onSuccess: () => void order.push('onSuccess'),
                    }),
                }),
                { wrapper: createTestQueryWrapper({ queryClient: createTestQueryClient() }) },
            )
            await waitFor(() => expect(result.current.query.data).toBe('first'))

            act(() => result.current.mutation.mutate())
            await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true))
            expect(order).toEqual(['refetch started', 'onSuccess'])
        })

        it('passes the variables and the result to invalidates', async () => {
            const invalidates = vi.fn(() => [])
            const { result } = renderHook(
                () => useMutation({ mutationFn: (id: string) => Promise.resolve(`saved ${id}`), invalidates }),
                { wrapper: createTestQueryWrapper() },
            )

            act(() => result.current.mutate('a'))
            await waitFor(() => expect(result.current.isSuccess).toBe(true))
            expect(invalidates).toHaveBeenCalledWith('a', 'saved a')
        })
    })

    type HeldRead = { resolve: (value: string) => void; reject: (error: Error) => void }

    // Every read waits until the test settles it, so a test sees what starts while one is in flight.
    const holdReads = () => {
        const reads: HeldRead[] = []
        let inFlight = 0
        let mostInFlight = 0
        const queryFn = () =>
            new Promise<string>((resolve, reject) => {
                inFlight++
                mostInFlight = Math.max(mostInFlight, inFlight)
                reads.push({
                    resolve: (value) => {
                        inFlight--
                        resolve(value)
                    },
                    reject: (error) => {
                        inFlight--
                        reject(error)
                    },
                })
            })
        return { reads, queryFn, mostInFlight: () => mostInFlight }
    }

    describe('invalidateAfterReads', () => {
        const key = queryKeys.study('in-flight')

        const observe = (queryFn: () => Promise<string>) => {
            const client = createTestQueryClient()
            renderHook(() => useQuery({ queryKey: key, queryFn }), {
                wrapper: createTestQueryWrapper({ queryClient: client }),
            })
            return client
        }

        const loadFirst = async (reads: HeldRead[]) => {
            await waitFor(() => expect(reads).toHaveLength(1))
            act(() => reads[0].resolve('first'))
        }

        it('reads an active query again after a first load that was in flight', async () => {
            const { reads, queryFn } = holdReads()
            const client = observe(queryFn)
            await waitFor(() => expect(reads).toHaveLength(1))

            const done = invalidateAfterReads(client, key)
            act(() => reads[0].resolve('stale'))
            await waitFor(() => expect(reads).toHaveLength(2))
            act(() => reads[1].resolve('fresh'))
            await act(() => done)

            expect(client.getQueryData(key)).toBe('fresh')
            expect(reads).toHaveLength(2)
        })

        it('neither waits for nor cancels a read with no observer, and marks it stale after it lands', async () => {
            const { reads, queryFn } = holdReads()
            const client = createTestQueryClient()
            const download = client.fetchQuery({ queryKey: key, queryFn })

            await invalidateAfterReads(client, key)
            expect(reads).toHaveLength(1)

            reads[0].resolve('archive')
            await expect(download).resolves.toBe('archive')
            await waitFor(() => expect(client.getQueryState(key)?.isInvalidated).toBe(true))
            expect(reads).toHaveLength(1)
        })

        it('adds one read, not one per call, when called twice during the same read', async () => {
            const { reads, queryFn } = holdReads()
            const client = observe(queryFn)
            await waitFor(() => expect(reads).toHaveLength(1))

            const done = Promise.all([invalidateAfterReads(client, key), invalidateAfterReads(client, key)])
            act(() => reads[0].resolve('stale'))
            await waitFor(() => expect(reads).toHaveLength(2))
            act(() => reads[1].resolve('fresh'))
            await act(() => done)

            expect(client.getQueryData(key)).toBe('fresh')
            expect(reads).toHaveLength(2)
        })

        it('reads again after a failed first load', async () => {
            const { reads, queryFn } = holdReads()
            const client = observe(queryFn)
            await waitFor(() => expect(reads).toHaveLength(1))

            const done = invalidateAfterReads(client, key)
            act(() => reads[0].reject(new Error('network')))
            await waitFor(() => expect(reads).toHaveLength(2))
            act(() => reads[1].resolve('fresh'))
            await act(() => done)

            expect(client.getQueryState(key)).toMatchObject({ status: 'success', data: 'fresh' })
            expect(reads).toHaveLength(2)
        })

        it('reads again after a failed refetch, and stops when that read fails too', async () => {
            const { reads, queryFn } = holdReads()
            const client = observe(queryFn)
            await loadFirst(reads)
            await waitFor(() => expect(client.getQueryData(key)).toBe('first'))
            act(() => void client.refetchQueries({ queryKey: key }))
            await waitFor(() => expect(reads).toHaveLength(2))

            const done = invalidateAfterReads(client, key)
            act(() => reads[1].reject(new Error('network')))
            await waitFor(() => expect(reads).toHaveLength(3))
            act(() => reads[2].reject(new Error('network')))
            await act(() => done)

            expect(reads).toHaveLength(3)
            expect(client.getQueryState(key)).toMatchObject({ status: 'error', data: 'first', isInvalidated: true })
        })

        it('marks a query stale without reading again when it unmounts during the read', async () => {
            const { reads, queryFn } = holdReads()
            const client = createTestQueryClient()
            const { unmount } = renderHook(() => useQuery({ queryKey: key, queryFn }), {
                wrapper: createTestQueryWrapper({ queryClient: client }),
            })
            await waitFor(() => expect(reads).toHaveLength(1))

            const done = invalidateAfterReads(client, key)
            unmount()
            reads[0].resolve('stale')
            await done

            expect(client.getQueryState(key)).toMatchObject({ data: 'stale', isInvalidated: true, fetchStatus: 'idle' })
            expect(reads).toHaveLength(1)
        })

        it('joins a follow-up read in flight instead of starting a second one beside it', async () => {
            const { reads, queryFn, mostInFlight } = holdReads()
            const client = observe(queryFn)
            await waitFor(() => expect(reads).toHaveLength(1))

            const done = invalidateAfterReads(client, key)
            act(() => reads[0].resolve('stale'))
            await waitFor(() => expect(reads).toHaveLength(2))

            const next = invalidateAfterReads(client, key)
            expect(reads).toHaveLength(2)
            act(() => reads[1].resolve('mid'))
            await waitFor(() => expect(reads).toHaveLength(3))
            act(() => reads[2].resolve('fresh'))
            await act(() => Promise.all([done, next]))

            expect(client.getQueryData(key)).toBe('fresh')
            expect(reads).toHaveLength(3)
            expect(mostInFlight()).toBe(1)
        })

        it('does not cancel a refetch that a fetchQuery joined', async () => {
            const { reads, queryFn, mostInFlight } = holdReads()
            const client = observe(queryFn)
            await loadFirst(reads)
            await waitFor(() => expect(client.getQueryData(key)).toBe('first'))
            act(() => void client.refetchQueries({ queryKey: key }))
            await waitFor(() => expect(reads).toHaveLength(2))
            const download = client.fetchQuery({ queryKey: key, queryFn, staleTime: 0 })

            const done = invalidateAfterReads(client, key)
            act(() => reads[1].resolve('second'))
            await expect(download).resolves.toBe('second')
            await waitFor(() => expect(reads).toHaveLength(3))
            act(() => reads[2].resolve('fresh'))
            await act(() => done)

            expect(client.getQueryData(key)).toBe('fresh')
            expect(mostInFlight()).toBe(1)
        })
    })

    describe('useMutation invalidates during a read', () => {
        const key = queryKeys.study('mutated-in-flight')

        // A loaded query whose second read is in flight, beside a mutation that invalidates it.
        const mountWithRefetch = async () => {
            const { reads, queryFn } = holdReads()
            const client = createTestQueryClient()
            const onSuccess = vi.fn(() => client.getQueryData(key))
            const { result } = renderHook(
                () => ({
                    query: useQuery({ queryKey: key, queryFn, retry: 1, retryDelay: 60_000 }),
                    mutation: useMutation<string, void>({
                        mutationFn: () => Promise.resolve('saved'),
                        invalidates: () => [key],
                        onSuccess,
                    }),
                }),
                { wrapper: createTestQueryWrapper({ queryClient: client }) },
            )
            await waitFor(() => expect(reads).toHaveLength(1))
            act(() => reads[0].resolve('first'))
            await waitFor(() => expect(client.getQueryData(key)).toBe('first'))
            act(() => void client.refetchQueries({ queryKey: key }))
            await waitFor(() => expect(reads).toHaveLength(2))
            return { reads, client, onSuccess, mutation: () => result.current.mutation }
        }

        const expectFreshReadBeforeOnSuccess = async ({
            reads,
            onSuccess,
            mutation,
        }: Awaited<ReturnType<typeof mountWithRefetch>>) => {
            await waitFor(() => expect(reads).toHaveLength(3))
            expect(onSuccess).not.toHaveBeenCalled()

            act(() => reads[2].resolve('fresh'))
            await waitFor(() => expect(mutation().isSuccess).toBe(true))
            expect(onSuccess).toHaveBeenCalledOnce()
            expect(onSuccess).toHaveReturnedWith('fresh')
        }

        it('reads again instead of joining a refetch that can predate the write', async () => {
            const mounted = await mountWithRefetch()

            act(() => mounted.mutation().mutate())
            await waitFor(() => expect(mounted.reads).toHaveLength(3))
            await act(async () => mounted.reads[1].resolve('stale'))

            await expectFreshReadBeforeOnSuccess(mounted)
            expect(mounted.client.getQueryData(key)).toBe('fresh')
        })

        it('reads again before the caller onSuccess when a refetch is retrying a failure', async () => {
            const mounted = await mountWithRefetch()
            act(() => mounted.reads[1].reject(new Error('network')))
            await waitFor(() => expect(mounted.client.getQueryState(key)?.fetchFailureCount).toBe(1))

            act(() => mounted.mutation().mutate())

            await expectFreshReadBeforeOnSuccess(mounted)
        })

        it('does not hold the caller onSuccess behind a download with no observer', async () => {
            const { reads, queryFn } = holdReads()
            const client = createTestQueryClient()
            const archives = queryKeys.jobEncryptedFiles('job-1', 'researcher', 'fp')
            const download = client.fetchQuery({ queryKey: archives, queryFn })
            const onSuccess = vi.fn()
            const { result } = renderHook(
                () =>
                    useMutation<string, void>({
                        mutationFn: () => Promise.resolve('saved'),
                        invalidates: () => [queryKeys.job('job-1')],
                        onSuccess,
                    }),
                { wrapper: createTestQueryWrapper({ queryClient: client }) },
            )

            act(() => result.current.mutate())
            await waitFor(() => expect(result.current.isSuccess).toBe(true))
            expect(onSuccess).toHaveBeenCalledOnce()
            expect(reads).toHaveLength(1)

            reads[0].resolve('archive')
            await expect(download).resolves.toBe('archive')
            expect(reads).toHaveLength(1)
        })
    })
})
