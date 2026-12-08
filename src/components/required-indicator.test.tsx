import { describe, expect, it, renderWithProviders, screen } from '@/tests/unit.helpers'
import { RequiredIndicator } from './required-indicator'

describe('RequiredIndicator', () => {
    it('paints the asterisk with the design color', () => {
        renderWithProviders(<RequiredIndicator />)

        // The token var is what lands inline; it resolves to red.7 via error.text.
        expect(screen.getByText('*').getAttribute('style') || '').toContain('--si-color-error-text')
    })

    // Screen readers skip aria-label on a plain span, so "required" has to be real text.
    it('hides the asterisk from screen readers and gives them "required" as text', () => {
        renderWithProviders(<RequiredIndicator />)

        expect(screen.getByText('*')).toHaveAttribute('aria-hidden', 'true')
        expect(screen.getByText('required')).toBeInTheDocument()
    })

    it('reads as "required" in the name of the field it labels, without the asterisk', () => {
        renderWithProviders(
            <>
                <label htmlFor="title">
                    Title
                    <RequiredIndicator />
                </label>
                <input id="title" />
            </>,
        )

        expect(screen.getByRole('textbox', { name: 'Title required' })).toBeInTheDocument()
    })

    // OTTER-662: a bare asterisk fell back to Mantine's 16px regular beside a 14px semibold label.
    it('takes its font size and weight from the label it sits in', () => {
        renderWithProviders(<RequiredIndicator />)

        expect(screen.getByText('*')).toHaveAttribute('data-inherit')
    })

    it('renders nothing for a field that is not required', () => {
        renderWithProviders(<RequiredIndicator isVisible={false} />)

        expect(screen.queryByText('*')).toBeNull()
        expect(screen.queryByText('required')).toBeNull()
    })
})
