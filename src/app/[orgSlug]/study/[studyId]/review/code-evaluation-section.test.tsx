import { useEffect } from 'react'
import { within } from '@testing-library/react'
import {
    describe,
    expect,
    fireEvent,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    userEvent,
    waitFor,
} from '@/tests/unit.helpers'
import { useForm, type UseFormReturnType } from '@mantine/form'

import { LINK_CARD_DIALOG_LABEL } from '@/components/link-hover-card/copy'
import { CodeReviewFeedbackProviderShare } from '@/lib/realtime/code-review-feedback-provider-context'
import { Routes } from '@/lib/routes'
import { type CodeReviewCriteriaDraft, type CodeReviewCriteriaKey } from '@/hooks/use-code-review-evaluation-map'
import { CodeEvaluationSection } from './code-evaluation-section'

const EXPECTED_LABELS: Record<CodeReviewCriteriaKey, string> = {
    proposalAlignment: 'Does code align with the approved proposal?',
    agreementCompliance: 'Does code align with the Study Agreement?',
    privacyProtection: 'Could the outputs expose any PII?',
}

type FormShape = { criteria: CodeReviewCriteriaDraft }

const initialDraft: CodeReviewCriteriaDraft = {
    proposalAlignment: null,
    agreementCompliance: null,
    privacyProtection: null,
}

const PROPOSAL_HREF = '/test-org/study/test-study/review/proposal'

const renderSection = ({
    validateOnBlur = false,
    isTestStudy = false,
}: { validateOnBlur?: boolean; isTestStudy?: boolean } = {}) => {
    const handle: { form: UseFormReturnType<FormShape> | null } = { form: null }
    const Harness = () => {
        const form = useForm<FormShape>({ initialValues: { criteria: initialDraft } })
        useEffect(() => {
            handle.form = form
        }, [form])
        return (
            <CodeReviewFeedbackProviderShare>
                <CodeEvaluationSection
                    form={form}
                    enabled
                    proposalHref={PROPOSAL_HREF}
                    isTestStudy={isTestStudy}
                    validateOnBlur={validateOnBlur}
                />
            </CodeReviewFeedbackProviderShare>
        )
    }
    renderWithProviders(<Harness />)
    return {
        get form() {
            if (!handle.form) throw new Error('Harness did not capture form')
            return handle.form
        },
    }
}

const waitForCardToClose = () =>
    waitFor(() => expect(screen.queryByRole('dialog', { name: LINK_CARD_DIALOG_LABEL })).toBeNull())

describe('CodeEvaluationSection', () => {
    it('renders the heading, attention alert, and the three criteria rows', () => {
        renderSection()

        expect(screen.getByText('Code evaluation')).toBeInTheDocument()
        expect(screen.getByTestId('code-evaluation-attention')).toHaveTextContent(/This checklist is for guidance only/)
        expect(screen.getByText('Evaluation criteria')).toBeInTheDocument()

        for (const [key, label] of Object.entries(EXPECTED_LABELS)) {
            expect(screen.getByTestId(`criteria-row-${key}`)).toHaveTextContent(label)
        }
    })

    it('renders the guidance notice as a static note, not an alert that interrupts the page title', () => {
        renderSection()

        expect(screen.getByRole('note')).toBe(screen.getByTestId('code-evaluation-attention'))
        expect(screen.queryByRole('alert')).toBeNull()
    })

    it('links proposal to the review proposal page in a new tab', () => {
        renderSection()
        const link = screen.getByTestId('criteria-proposal-link')
        expect(link).toHaveAttribute('href', PROPOSAL_HREF)
        expect(link).toHaveAttribute('target', '_blank')
        expect(link).toHaveAttribute('data-underline', 'always')
        expect(link).toHaveTextContent('proposal')
        expect(link.querySelector('svg')).toBeInTheDocument()
    })

    it('links Study Agreement to the legal page in a new tab', () => {
        renderSection()
        const link = screen.getByTestId('criteria-agreement-link')
        expect(link).toHaveAttribute('href', Routes.legal)
        expect(link).toHaveAttribute('target', '_blank')
        expect(link).toHaveAttribute('data-underline', 'always')
        expect(link).toHaveTextContent('Study Agreement')
        expect(link.querySelector('svg')).toBeInTheDocument()
    })

    it('shows the link card on hover for both criterion links and leaves a click to the browser', async () => {
        await mockSessionWithTestData()
        const user = userEvent.setup()
        renderSection()

        for (const testId of ['criteria-proposal-link', 'criteria-agreement-link']) {
            const link = screen.getByTestId(testId)
            await user.hover(link)
            expect(await screen.findByRole('dialog', { name: LINK_CARD_DIALOG_LABEL })).toBeInTheDocument()

            expect(fireEvent.click(link)).toBe(true)
            await waitForCardToClose()
            await user.unhover(link)
        }
    })

    it('explains the agreements criterion on hover, without a link, when the study is a test study', async () => {
        const user = userEvent.setup()
        renderSection({ isTestStudy: true })

        const row = screen.getByTestId('criteria-row-agreementCompliance')
        expect(within(row).queryByTestId('criteria-agreement-link')).toBeNull()

        await user.hover(within(row).getByTestId('criteria-agreement-term'))
        expect(await screen.findByRole('tooltip')).toHaveTextContent(
            'This is a test study. It does not require a Study Agreement.',
        )
    })

    it('opens the test study note when the agreements term is reached by Tab, and closes it on Escape', async () => {
        const user = userEvent.setup()
        renderSection({ isTestStudy: true })

        within(screen.getByTestId('criteria-row-proposalAlignment')).getAllByRole('radio')[0].focus()
        await user.tab()

        const term = screen.getByTestId('criteria-agreement-term')
        expect(term).toHaveFocus()
        expect(await screen.findByRole('tooltip')).toHaveTextContent(
            'This is a test study. It does not require a Study Agreement.',
        )
        expect(term).toHaveAccessibleDescription('This is a test study. It does not require a Study Agreement.')

        await user.keyboard('{Escape}')
        await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    })

    it('links the agreements criterion without the test study note for an ordinary study', () => {
        renderSection()

        const row = screen.getByTestId('criteria-row-agreementCompliance')
        expect(within(row).getByTestId('criteria-agreement-link')).toBeInTheDocument()
        expect(within(row).queryByText(/This is a test study/i)).toBeNull()
    })

    it('updates the form value when a radio is selected', async () => {
        const user = userEvent.setup()
        const refs = renderSection()

        const yesRadios = screen.getAllByRole('radio', { name: /^Yes$/i })
        await user.click(yesRadios[0])
        expect(refs.form.getValues().criteria.proposalAlignment).toBe('yes')

        const noRadios = screen.getAllByRole('radio', { name: /^No$/i })
        await user.click(noRadios[1])
        expect(refs.form.getValues().criteria.agreementCompliance).toBe('no')
    })

    it('wires every criterion radiogroup to its visible label', () => {
        renderSection()

        for (const key of Object.keys(EXPECTED_LABELS)) {
            const labelId = `criteria-${key}-label`
            const radioGroup = screen.getByRole('radiogroup', {
                name: (_name, el) => el.getAttribute('aria-labelledby') === labelId,
            })
            expect(radioGroup).toBeInTheDocument()
        }
    })
})
