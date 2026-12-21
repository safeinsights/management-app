import { describe, expect, it, renderWithProviders, screen } from '@/tests/unit.helpers'
import { InfoIcon } from './icons'

describe('InfoIcon', () => {
    it('has a generic name when the caller gives none', () => {
        renderWithProviders(<InfoIcon />)

        expect(screen.getByRole('button', { name: 'More information' })).toBeInTheDocument()
    })

    it('takes the name the caller gives', () => {
        renderWithProviders(<InfoIcon aria-label="About the Semgrep scan" />)

        expect(screen.getByRole('button', { name: 'About the Semgrep scan' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'More information' })).toBeNull()
    })
})
