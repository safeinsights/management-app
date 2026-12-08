import { memoryRouter } from 'next-router-mock'
import { Routes } from '@/lib/routes'
import {
    act,
    describe,
    expect,
    fireEvent,
    it,
    renderHook,
    renderWithProviders,
    screen,
    vi,
    waitFor,
} from '@/tests/unit.helpers'
import { NewStudyButton, useNewStudyNavigation } from './new-study-button'

const href = Routes.studyRequest({ orgSlug: 'lab' })

describe('useNewStudyNavigation', () => {
    it('takes over the link navigation and pushes the setup route', async () => {
        memoryRouter.setCurrentUrl('/')
        const { result } = renderHook(() => useNewStudyNavigation(href))
        const preventDefault = vi.fn()

        act(() => result.current.onNavigate({ preventDefault }))

        expect(preventDefault).toHaveBeenCalled()
        await waitFor(() => expect(memoryRouter.asPath).toBe(href))
        await waitFor(() => expect(result.current.isPending).toBe(false))
    })

    it('leaves the navigation alone without a destination', () => {
        const { result } = renderHook(() => useNewStudyNavigation(undefined))
        const preventDefault = vi.fn()

        act(() => result.current.onNavigate({ preventDefault }))

        expect(preventDefault).not.toHaveBeenCalled()
        expect(result.current.isPending).toBe(false)
    })
})

describe('NewStudyButton', () => {
    it('keeps its label, disables itself and swallows a second click while pending', () => {
        renderWithProviders(<NewStudyButton href={href} isPending isVisible />)

        const button = screen.getByTestId('new-study')
        expect(button).toHaveTextContent('New study')
        expect(button).toHaveAttribute('aria-disabled', 'true')
        expect(button).toHaveAttribute('aria-busy', 'true')
        expect(button).toHaveAttribute('data-disabled')
        expect(fireEvent.click(button)).toBe(false)
    })

    it('is an enabled link to the setup route when not pending', () => {
        renderWithProviders(<NewStudyButton href={href} isPending={false} isVisible />)

        const button = screen.getByTestId('new-study')
        expect(button).toHaveAttribute('href', href)
        expect(button).not.toHaveAttribute('aria-disabled')
        expect(button).not.toHaveAttribute('data-disabled')
    })

    it('renders nothing when not visible', () => {
        renderWithProviders(<NewStudyButton href={href} isPending={false} isVisible={false} />)

        expect(screen.queryByTestId('new-study')).toBeNull()
    })
})
