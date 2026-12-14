import { vi } from 'vitest'
import { describe, it, expect, beforeEach, renderHook, act, createTestQueryWrapper } from '@/tests/unit.helpers'
import { notifications } from '@mantine/notifications'
import { useWorkspaceLauncher } from './use-workspace-launcher'

const mockWindowOpen = vi.fn()
Object.defineProperty(window, 'open', {
    value: mockWindowOpen,
    writable: true,
})

const studyId = '01a11e77-c475-76d9-a1c2-765bf7fd232d'

describe('useWorkspaceLauncher', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mockWindowOpen.mockReturnValue({ closed: false })
    })

    // Opened inside the click, so the popup blocker lets it through; that tab starts the IDE.
    it('opens the study IDE route in its own tab', () => {
        const onSuccess = vi.fn()
        const { result } = renderHook(() => useWorkspaceLauncher({ studyId, onSuccess }), {
            wrapper: createTestQueryWrapper(),
        })

        act(() => result.current.launchWorkspace())

        expect(mockWindowOpen).toHaveBeenCalledWith(`/ide/${studyId}`, `ide-for-study-${studyId}`)
        expect(onSuccess).toHaveBeenCalledTimes(1)
        expect(notifications.show).not.toHaveBeenCalled()
    })

    it('opens in the current tab on a ctrl-click', () => {
        const { result } = renderHook(() => useWorkspaceLauncher({ studyId }), { wrapper: createTestQueryWrapper() })

        act(() => result.current.launchWorkspace({ sameWindow: true }))

        expect(mockWindowOpen).toHaveBeenCalledWith(`/ide/${studyId}`, '_self')
    })

    it.each([
        ['no window', null],
        ['a closed window', { closed: true }],
    ])('offers a link when the popup is blocked (%s)', (_label, opened) => {
        mockWindowOpen.mockReturnValue(opened)
        const { result } = renderHook(() => useWorkspaceLauncher({ studyId }), { wrapper: createTestQueryWrapper() })

        act(() => result.current.launchWorkspace())

        expect(notifications.show).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Popup blocked', color: 'yellow', autoClose: false }),
        )
    })
})
