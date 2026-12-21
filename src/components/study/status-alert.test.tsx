import {
    describe,
    expect,
    hydrateServerHtml,
    it,
    renderToServerHtml,
    renderWithProviders,
    screen,
    userEvent,
    vi,
} from '@/tests/unit.helpers'
import {
    STATUS_ALERT_SEPARATOR,
    StaticAlert,
    StatusAlert,
    statusAlertTitle,
    type StatusAlertVariant,
} from './status-alert'

describe('statusAlertTitle', () => {
    it('appends the date after the separator', () => {
        renderWithProviders(
            <StatusAlert
                variant="success"
                title={statusAlertTitle('Proposal approved', new Date('2026-04-20T10:00:00Z'))}
            >
                Body copy
            </StatusAlert>,
        )

        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveTextContent(`Proposal approved ${STATUS_ALERT_SEPARATOR} Apr 20, 2026`)
        expect(alert.querySelector('time')).toHaveAttribute('datetime', '2026-04-20T10:00:00.000Z')
    })

    // 01:30 UTC is still the previous evening in the US, so a server-formatted day would be wrong there.
    const banner = (
        <StatusAlert variant="success" title={statusAlertTitle('Code approved', '2026-09-24T01:30:00Z')}>
            Body copy
        </StatusAlert>
    )

    it('sends the instant but no date or separator in the server HTML', () => {
        const html = renderToServerHtml(banner)

        expect(html).toMatch(/datetime="2026-09-24T01:30:00.000Z"/i)
        expect(html).toContain('Code approved')
        expect(html).not.toContain('Sep 2')
        expect(html).not.toContain(STATUS_ALERT_SEPARATOR)
    })

    it('hydrates without a mismatch and then shows the date', async () => {
        const { recoverableErrors } = hydrateServerHtml(banner)

        // Tests run in America/Chicago.
        expect(await screen.findByText('Sep 23, 2026')).toBeInTheDocument()
        expect(screen.getByTestId('status-alert')).toHaveTextContent(
            `Code approved ${STATUS_ALERT_SEPARATOR} Sep 23, 2026`,
        )
        expect(recoverableErrors).toEqual([])
    })

    it('leaves the title bare, separator included, when there is no date', () => {
        for (const missing of [null, undefined]) {
            expect(statusAlertTitle('Proposal approved', missing)).toBe('Proposal approved')
        }
    })
})

describe('StatusAlert', () => {
    it('renders the informative view with its title and body', () => {
        renderWithProviders(
            <StatusAlert variant="informative" title="Heads up">
                Body copy
            </StatusAlert>,
        )
        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveAttribute('data-variant', 'informative')
        expect(alert).toHaveTextContent('Heads up')
        expect(alert).toHaveTextContent('Body copy')
    })

    it('renders the action view when the variant switches', () => {
        renderWithProviders(
            <StatusAlert variant="action" title="Action needed">
                Take action now
            </StatusAlert>,
        )
        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveAttribute('data-variant', 'action')
        expect(alert).toHaveTextContent('Action needed')
        expect(alert).toHaveTextContent('Take action now')
    })

    it('renders the success view with its title and body (OTTER-696)', () => {
        renderWithProviders(
            <StatusAlert variant="success" title="All good">
                Nothing left to do
            </StatusAlert>,
        )
        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveAttribute('data-variant', 'success')
        expect(alert).toHaveTextContent('All good')
        expect(alert).toHaveTextContent('Nothing left to do')
    })

    // Each variant is the Figma Alert's light status pair (status/*/bg-light under status/*/text-icon),
    // so a token remap or ramp reorder would silently repaint a banner while the data-variant
    // assertions all still pass.
    it.each<[StatusAlertVariant, string, string]>([
        ['informative', '#e7f1fe', '#004594'],
        ['action', '#fffae7', '#5e4418'],
        ['success', '#ecf4ee', '#285831'],
        ['decline', '#fbeceb', '#7e241e'],
    ])('paints the %s variant from its library tokens', (variant, bg, accent) => {
        renderWithProviders(
            <StatusAlert variant={variant} title="Alert title">
                Body copy
            </StatusAlert>,
        )
        expect(getComputedStyle(screen.getByTestId('status-alert')).backgroundColor).toBe(bg)
        expect(getComputedStyle(screen.getByText('Alert title')).color).toBe(accent)
    })

    it('lets the icon inherit the accent rather than setting its own colour', () => {
        renderWithProviders(
            <StatusAlert variant="decline" title="Proposal declined">
                Body copy
            </StatusAlert>,
        )
        const icon = screen.getByTestId('status-alert').querySelector('.mantine-Alert-icon')
        expect(icon).not.toBeNull()
        expect(getComputedStyle(icon as Element).color).toBe('#7e241e')
    })

    it('runs a lead-in inline in the body when there is no title, with no dismiss button', () => {
        renderWithProviders(
            <StatusAlert variant="informative">
                <strong>Important:</strong> Read this first
            </StatusAlert>,
        )
        expect(screen.getByTestId('status-alert')).toHaveTextContent(/^Important: Read this first$/)
        expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
    })

    it('offers a dismiss button when given onClose', async () => {
        const onClose = vi.fn()
        renderWithProviders(
            <StatusAlert variant="informative" onClose={onClose}>
                Read this first
            </StatusAlert>,
        )
        await userEvent.setup().click(screen.getByRole('button', { name: 'Dismiss' }))
        expect(onClose).toHaveBeenCalledOnce()
    })

    it('is a region named by its title, not a live region, unless announcing is requested', () => {
        renderWithProviders(
            <StatusAlert variant="action" title="Action needed">
                Take action now
            </StatusAlert>,
        )
        const banner = screen.getByRole('region', { name: 'Action needed' })
        expect(banner).toBe(screen.getByTestId('status-alert'))
        expect(banner).not.toHaveAttribute('aria-live')
        // Mantine's role="alert" would interrupt the route-title announcement on page load.
        expect(screen.queryByRole('alert')).toBeNull()
    })

    it('announces politely — never assertively — and atomically when asked to', () => {
        renderWithProviders(
            <StatusAlert variant="success" title="All good" announce>
                Nothing left to do
            </StatusAlert>,
        )
        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveAttribute('aria-live', 'polite')
        expect(alert).not.toHaveAttribute('aria-live', 'assertive')
        // Mantine's Alert defaults to role="alert", an implicitly assertive region.
        expect(alert).toHaveAttribute('role', 'status')
        expect(alert).toHaveAttribute('aria-atomic', 'true')
    })
})

describe('StaticAlert', () => {
    it('is a note, not an alert that talks over the route-title announcement', () => {
        renderWithProviders(<StaticAlert title="Code review is closed">No further edits.</StaticAlert>)

        expect(screen.getByRole('note')).toHaveTextContent('No further edits.')
        expect(screen.queryByRole('alert')).toBeNull()
    })
})
