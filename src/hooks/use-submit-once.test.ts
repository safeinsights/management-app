import {
    act,
    createTestQueryWrapper,
    describe,
    expect,
    it,
    renderHook,
    vi,
    waitForPendingMutations,
} from '@/tests/unit.helpers'
import { useMutation } from '@/common'
import { useSubmitOnce } from './use-submit-once'

const renderSubmitOnce = (mutationFn: () => Promise<string>) =>
    renderHook(() => useSubmitOnce(useMutation({ mutationFn })), { wrapper: createTestQueryWrapper() })

describe('useSubmitOnce', () => {
    // Callers memoize their own callbacks and context values on submit.
    it('keeps the same submit function across renders', () => {
        const { result, rerender } = renderSubmitOnce(vi.fn(async () => 'done'))
        const firstSubmit = result.current.submit

        rerender()

        expect(result.current.submit).toBe(firstSubmit)
    })

    it('sends once and stays submitting after a success', async () => {
        const mutationFn = vi.fn(async () => 'done')
        const { result, rerender } = renderSubmitOnce(mutationFn)

        act(() => result.current.submit())
        rerender()
        act(() => result.current.submit())

        await waitForPendingMutations()

        expect(mutationFn).toHaveBeenCalledTimes(1)
        expect(result.current.isSubmitting).toBe(true)
    })
})
