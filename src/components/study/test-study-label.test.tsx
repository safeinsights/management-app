import { describe, expect, it, renderWithProviders, screen, userEvent } from '@/tests/unit.helpers'
import { TEST_STUDY_NOTE, TestStudyLabel } from './test-study-label'

describe('TestStudyLabel', () => {
    it('opens the note as a description when the badge takes focus', async () => {
        const user = userEvent.setup()
        renderWithProviders(<TestStudyLabel isVisible />)

        await user.tab()
        const badge = screen.getByRole('button', { name: 'Test study' })
        expect(badge).toHaveFocus()
        expect(badge).not.toHaveAttribute('aria-haspopup')
        expect(await screen.findByText(TEST_STUDY_NOTE)).toBeVisible()
        expect(badge).toHaveAccessibleDescription(TEST_STUDY_NOTE)
    })
})
