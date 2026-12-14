import { describe, expect, it, renderWithProviders, screen, userEvent, vi } from '@/tests/unit.helpers'
import { LaunchIdeControl } from './launch-ide-control'

describe('LaunchIdeControl', () => {
    it('launches on click', async () => {
        const onLaunch = vi.fn()
        renderWithProviders(<LaunchIdeControl onLaunch={onLaunch} />)

        await userEvent.setup().click(screen.getByRole('button', { name: /launch ide/i }))
        expect(onLaunch).toHaveBeenCalledTimes(1)
    })

    it('renders nothing when hidden', () => {
        renderWithProviders(<LaunchIdeControl onLaunch={vi.fn()} isVisible={false} />)
        expect(screen.queryByRole('button', { name: /launch ide/i })).not.toBeInTheDocument()
    })
})
