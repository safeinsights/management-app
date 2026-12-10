import {
    beforeAll,
    describe,
    expect,
    it,
    preloadEditor,
    renderWithProviders,
    screen,
    simulateEditorSave,
    userEvent,
    waitFor,
} from '@/tests/unit.helpers'
import { vi } from 'vitest'
import { fieldErrorId } from '@/components/form-field'
import { ERROR_LINE_MIN_HEIGHT } from '@/components/errors'
import { useReviewFeedback } from '@/hooks/use-review-feedback'
import { REVIEW_FEEDBACK_FIELD_TITLE, REVIEW_FEEDBACK_MAX_CHARACTERS } from '@/lib/proposal-review'
import { overCharacterLimitError } from '@/lib/field-limits'
import { lexicalJson } from '@/lib/lexical'
import { CodeReviewFeedbackProviderShare } from '@/lib/realtime/code-review-feedback-provider-context'
import { SAVED_LABEL } from '@/components/save-status'
import { CodeReviewFeedbackSection, DECISION_GROUP_ID } from './code-review-feedback-section'

function CodeFeedbackTestWrapper({ decisionError = null }: { decisionError?: string | null }) {
    const feedback = useReviewFeedback()

    return (
        <CodeReviewFeedbackProviderShare>
            <button type="button" data-testid="simulate-blur" onClick={() => feedback.onBlur()}>
                simulate blur
            </button>
            <button
                type="button"
                data-testid="simulate-over-limit"
                onClick={() => feedback.onChange(lexicalJson('x'.repeat(REVIEW_FEEDBACK_MAX_CHARACTERS + 1)))}
            >
                simulate over limit
            </button>
            <CodeReviewFeedbackSection
                feedback={feedback}
                studyId="test-study-id"
                jobId="test-job-id"
                decisionValue={null}
                onDecisionChange={vi.fn()}
                onDecisionRestore={vi.fn()}
                onDecisionBlur={vi.fn()}
                decisionError={decisionError}
                labName="Test Lab"
            />
        </CodeReviewFeedbackProviderShare>
    )
}

beforeAll(preloadEditor)

describe('CodeReviewFeedbackSection', () => {
    it('renders the decision heading and intro copy', () => {
        renderWithProviders(<CodeFeedbackTestWrapper />)

        expect(screen.getByText('Decision')).toBeInTheDocument()
        expect(
            screen.getByText(
                'Share your decision and feedback with Test Lab based on the evaluation criteria above. You can also request clarifications, flag dataset risks, or outline required changes.',
            ),
        ).toBeInTheDocument()
    })

    // Mantine 9 appends a passed aria-describedby after its own description id; both must survive.
    it('describes each option by its body text and the shared error while the error shows', () => {
        renderWithProviders(<CodeFeedbackTestWrapper decisionError="Select a decision before submitting." />)

        for (const radio of screen.getAllByRole('radio')) {
            const ids = radio.getAttribute('aria-describedby')?.split(' ') ?? []
            expect(ids).toHaveLength(2)
            expect(ids).toContain(fieldErrorId(DECISION_GROUP_ID))
            expect(radio).toHaveAccessibleDescription(/Select a decision before submitting\.$/)
        }
    })

    it('displays the character counter and an empty error box while the field is clean', async () => {
        renderWithProviders(<CodeFeedbackTestWrapper />)

        // The collaborative editor is a lazy chunk, so the footer is not in the first render.
        expect(await screen.findByText(`0/${REVIEW_FEEDBACK_MAX_CHARACTERS}`)).toBeInTheDocument()
        const errorBox = document.getElementById(fieldErrorId('code-review-feedback'))!
        expect(errorBox).toBeEmptyDOMElement()
        // Reserved before the blur error, so it arriving mid-click moves nothing below (OTTER-964).
        expect(errorBox.style.minHeight).toBe(ERROR_LINE_MIN_HEIGHT)
    })

    it('renders the empty-field error in the same footer row as the character counter (OTTER-674)', async () => {
        const user = userEvent.setup()
        renderWithProviders(<CodeFeedbackTestWrapper />)

        await user.click(screen.getByTestId('simulate-blur'))

        const errorBox = await waitFor(() => {
            const box = document.getElementById(fieldErrorId('code-review-feedback'))
            expect(box).toHaveTextContent('Feedback is required.')
            return box
        })
        expect(errorBox?.parentElement).toContainElement(screen.getByText(`0/${REVIEW_FEEDBACK_MAX_CHARACTERS}`))
    })

    it('renders a vertical resize handle on the editor', async () => {
        renderWithProviders(<CodeFeedbackTestWrapper />)

        await screen.findByLabelText('Code review feedback')
        const surface = document.querySelector('.collaborative-editor-container') as HTMLElement
        expect(surface).toHaveAttribute('data-resizable')
    })
})

// OTTER-737: a separate instance of the same rule, so it gets its own boundary coverage.
describe('CodeReviewFeedbackSection character limit', () => {
    const OVER_LIMIT_ERROR = overCharacterLimitError(REVIEW_FEEDBACK_FIELD_TITLE, REVIEW_FEEDBACK_MAX_CHARACTERS)

    it('names the counter in the editor aria-describedby', async () => {
        renderWithProviders(<CodeFeedbackTestWrapper />)

        const editor = await screen.findByLabelText('Code review feedback')
        const counter = screen.getByText(`0/${REVIEW_FEEDBACK_MAX_CHARACTERS}`)
        expect(editor.getAttribute('aria-describedby')).toContain(counter.id)
    })

    it('shows the over-limit message without a blur, and announces it politely', async () => {
        const user = userEvent.setup()
        renderWithProviders(<CodeFeedbackTestWrapper />)

        await user.click(screen.getByTestId('simulate-over-limit'))

        const message = await screen.findByText(OVER_LIMIT_ERROR)
        expect(message.closest('[aria-live="polite"]')).not.toBeNull()
    })
})

// See the matching block in review-feedback-section.test.tsx.
describe('CodeReviewFeedbackSection save label and error exclusivity', () => {
    it('replaces the save label with the empty-field error rather than showing both', async () => {
        const user = userEvent.setup()
        renderWithProviders(<CodeFeedbackTestWrapper />)

        await screen.findByLabelText('Code review feedback')
        await simulateEditorSave()
        expect(screen.getByTestId('autosave-status')).toHaveTextContent(SAVED_LABEL)

        await user.click(screen.getByTestId('simulate-blur'))

        await waitFor(() => {
            expect(document.getElementById(fieldErrorId('code-review-feedback'))).toHaveTextContent(
                'Feedback is required.',
            )
        })
        expect(screen.queryByTestId('autosave-status')).toBeNull()
    })
})
