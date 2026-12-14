import { expect, it } from 'vitest'
import { FocusedLayoutShell } from './focused-layout-shell'
import { screen } from '@testing-library/react'
import { mockClerkSession, mockPathname, renderWithProviders } from '@/tests/unit.helpers'
import { MAIN_CONTENT_ID } from '@/lib/constants'
import { Routes } from '@/lib/routes'

it('renders without a user', async () => {
    mockClerkSession(null)

    renderWithProviders(
        <FocusedLayoutShell>
            <div>hello world</div>
        </FocusedLayoutShell>,
    )

    await screen.findByText('hello world')
})

// The library scopes surface/sidenav to frame fills; the shell painted purple.8, a rung the
// design never named, on every screen.
it('paints the shell frame from the sidenav token', async () => {
    mockClerkSession(null)

    renderWithProviders(
        <FocusedLayoutShell>
            <div>hello world</div>
        </FocusedLayoutShell>,
    )

    await screen.findByText('hello world')
    const header = document.querySelector('.mantine-AppShell-header')
    const main = document.querySelector('.mantine-AppShell-main')
    expect(header?.getAttribute('style')).toContain('--si-color-surface-sidenav')
    expect(main?.getAttribute('style')).toContain('--si-color-surface-sidenav')
})

// useRouteFocus finds main by this id, and tabindex -1 is what lets a landmark take focus.
it('renders main as the route-change focus target', () => {
    mockClerkSession(null)

    renderWithProviders(
        <FocusedLayoutShell>
            <div>hello world</div>
        </FocusedLayoutShell>,
    )

    const main = screen.getByRole('main')
    expect(main).toHaveAttribute('id', MAIN_CONTENT_ID)
    expect(main).toHaveAttribute('tabindex', '-1')
})

it('makes the header logo a link that restarts sign-in during the sign-in flow', () => {
    mockClerkSession(null)
    mockPathname(Routes.accountSignin)

    renderWithProviders(
        <FocusedLayoutShell>
            <div>hello world</div>
        </FocusedLayoutShell>,
    )

    const link = screen.getByRole('link', { name: 'SafeInsights, restart sign-in' })
    expect(link).toHaveAttribute('href', `${Routes.accountSignin}?restart=true`)
})

it('leaves the header logo inert outside the sign-in flow', () => {
    mockClerkSession(null)
    mockPathname('/dashboard')

    renderWithProviders(
        <FocusedLayoutShell>
            <div>hello world</div>
        </FocusedLayoutShell>,
    )

    expect(screen.queryByRole('link', { name: /restart sign-in/ })).toBeNull()
})
