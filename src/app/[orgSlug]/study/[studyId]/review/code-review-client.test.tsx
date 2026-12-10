import { vi } from 'vitest'
import { memoryRouter } from 'next-router-mock'
import { notifications } from '@mantine/notifications'
import {
    act,
    actionResult,
    beforeAll,
    db,
    describe,
    editorProviderFor,
    expect,
    insertTestJobStatus,
    insertTestStudyJobData,
    it,
    mockSessionWithTestData,
    preloadEditor,
    renderWithProviders,
    screen,
    setEditorText,
    syncEditorProvider,
    userEvent,
    waitFor,
    waitForPendingMutations,
    within,
} from '@/tests/unit.helpers'
import { Routes } from '@/lib/routes'
import { REVIEW_DECIDED_NOTIFICATION_ID } from '@/lib/review-decision'
import { codeReviewFeedbackDocName } from '@/lib/collaboration-documents'
import type { StepNav } from '@/lib/study-screen'
import { getStudyAction, type SelectedStudy } from '@/server/actions/study.actions'
import { latestJobForStudy } from '@/server/db/queries'
import { CodeReviewClient } from './code-review-client'
import { CODE_DECISION_MAP_NAME } from './code-review-feedback-section'

// A recorded decision emails the lab. Spread the real module: mailer reads SI_EMAIL from it.
vi.mock('@/server/mailgun', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/server/mailgun')>()),
    deliver: vi.fn(),
}))

async function setupValidReviewableJob(
    labName = 'Rice University',
    studyStatus: SelectedStudy['status'] = 'PENDING-REVIEW',
) {
    const { org, user } = await mockSessionWithTestData({ orgSlug: 'test-org', orgType: 'enclave' })
    const { study: dbStudy } = await insertTestStudyJobData({
        org,
        researcherId: user.id,
        studyStatus,
        jobStatus: 'CODE-SUBMITTED',
        title: 'Effect of Reading Comprehension Tools',
    })
    const study = actionResult(await getStudyAction({ studyId: dbStudy.id }))
    const job = await latestJobForStudy(study.id)
    const studyWithLab: SelectedStudy = { ...study, submittingLabName: labName }
    const previousHref = Routes.studyReviewProposal({ orgSlug: org.slug, studyId: study.id })
    const nav: StepNav = {
        back: { label: 'Previous step', href: previousHref, variant: 'subtle', testId: 'cta-previous-step' },
    }
    return { study: studyWithLab, job, orgSlug: org.slug, previousHref, nav }
}

async function fillAllCriteria(user: ReturnType<typeof userEvent.setup>) {
    const evaluation = screen.getByTestId('code-evaluation-section')
    const yesRadios = evaluation.querySelectorAll('input[type="radio"][value="yes"]')
    for (const radio of Array.from(yesRadios)) {
        await user.click(radio as HTMLElement)
    }
}

async function fillFeedback() {
    await setEditorText(await screen.findByRole('textbox', { name: 'Code review feedback' }), 'sample feedback body')
}

const firstRadioIn = (testId: string) => within(screen.getByTestId(testId)).getAllByRole('radio')[0]

// Blur a radio group without selecting: focus it, then click outside. A click on another control
// in the group would answer it.
async function visitAndLeave(user: ReturnType<typeof userEvent.setup>, testId: string) {
    firstRadioIn(testId).focus()
    await user.click(screen.getByTestId('code-evaluation-attention'))
}

beforeAll(preloadEditor)

describe('CodeReviewClient decision selector', () => {
    it('renders both decision options with their titles and descriptions', async () => {
        const { study, job, orgSlug, nav } = await setupValidReviewableJob('Rice University')
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        expect(screen.getByTestId('code-review-decision-approve')).toBeInTheDocument()
        expect(screen.getByTestId('code-review-decision-needs-clarification')).toBeInTheDocument()
        expect(screen.queryByTestId('code-review-decision-reject')).not.toBeInTheDocument()

        expect(screen.getByText('Approve and run code')).toBeInTheDocument()
        expect(screen.getByText('Request revision')).toBeInTheDocument()
        expect(screen.queryByText('Reject and end study')).not.toBeInTheDocument()

        expect(
            screen.getByText(
                'The code will run in your secure enclave and your feedback will be shared with Rice University.',
            ),
        ).toBeInTheDocument()
        expect(
            screen.getByText('Send the code back to Rice University for changes or additional information.'),
        ).toBeInTheDocument()
    })

    it('renders the editable review form (not "Code review is closed") for an APPROVED study with a reviewable job', async () => {
        // OTTER-552: a resubmission leaves the study APPROVED while the latest job is
        // CODE-SUBMITTED, and editability is job-driven.
        const { study, job, orgSlug, nav } = await setupValidReviewableJob('Rice University', 'APPROVED')
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        expect(screen.queryByTestId('code-review-closed-alert')).not.toBeInTheDocument()
        expect(screen.getByTestId('code-review-submit')).toBeInTheDocument()
    })

    it('renders "Code review is closed" once the job has a decision (CODE-CHANGES-REQUESTED)', async () => {
        const { study, job, orgSlug, nav } = await setupValidReviewableJob('Rice University', 'APPROVED')
        renderWithProviders(
            <CodeReviewClient
                orgSlug={orgSlug}
                study={study}
                job={job}
                latestJobStatus="CODE-CHANGES-REQUESTED"
                nav={nav}
            />,
        )

        expect(screen.getByTestId('code-review-closed-alert')).toBeInTheDocument()
        expect(screen.queryByTestId('code-review-submit')).not.toBeInTheDocument()
    })

    it('keeps Submit decision enabled regardless of field state', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        expect(screen.getByTestId('code-review-submit')).toBeEnabled()

        await fillAllCriteria(user)
        expect(screen.getByTestId('code-review-submit')).toBeEnabled()
    })

    it('shows decision error on submit click when no decision is selected', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await fillAllCriteria(user)
        await user.click(screen.getByTestId('code-review-submit'))

        const feedbackSection = screen.getByTestId('code-review-section')
        await waitFor(() => {
            expect(within(feedbackSection).getByText('Select an option before submitting.')).toBeInTheDocument()
        })
        const approve = screen.getByTestId('code-review-decision-approve')
        expect(approve).toHaveAttribute('aria-invalid', 'true')
        expect(approve.getAttribute('aria-describedby')).toContain('code-review-decision-group-error')
        const errorBox = document.getElementById('code-review-decision-group-error')
        expect(errorBox).toHaveAttribute('aria-live', 'polite')
        expect(errorBox!.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('shows criteria errors on submit click when no criteria are selected', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await user.click(screen.getByTestId('code-review-submit'))

        const evaluationSection = screen.getByTestId('code-evaluation-section')
        await waitFor(() => {
            expect(within(evaluationSection).getByText('Select an answer for each criterion.')).toBeInTheDocument()
        })
        const firstCriterionRadio = firstRadioIn('criteria-row-proposalAlignment')
        expect(firstCriterionRadio).toHaveAttribute('aria-invalid', 'true')
        expect(firstCriterionRadio.getAttribute('aria-describedby')).toContain('code-evaluation-criteria-error')
        const errorBox = document.getElementById('code-evaluation-criteria-error')
        expect(errorBox).toHaveAttribute('aria-live', 'polite')
        expect(errorBox!.compareDocumentPosition(firstCriterionRadio) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('flags the empty feedback field with the lab name on submit click', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob('Rice University')
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )
        await screen.findByRole('textbox', { name: 'Code review feedback' })

        await user.click(screen.getByTestId('code-review-submit'))

        await waitFor(() => {
            expect(screen.getByText('Enter your feedback for Rice University.')).toBeInTheDocument()
        })
    })

    it('does not flag the criteria or decision radios on blur before the first submit click', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await visitAndLeave(user, 'criteria-row-proposalAlignment')
        await visitAndLeave(user, 'code-review-section')

        expect(screen.queryByText('Select an answer for each criterion.')).not.toBeInTheDocument()
        expect(screen.queryByText('Select an option before submitting.')).not.toBeInTheDocument()

        await user.click(screen.getByTestId('code-review-submit'))
        await waitFor(() => {
            expect(screen.getByText('Select an answer for each criterion.')).toBeInTheDocument()
            expect(screen.getByText('Select an option before submitting.')).toBeInTheDocument()
        })
    })

    it('flags the empty feedback field on blur, before any submit click', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob('Rice University')
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await user.click(await screen.findByRole('textbox', { name: 'Code review feedback' }))
        await user.click(screen.getByTestId('code-evaluation-attention'))

        await waitFor(() => {
            expect(screen.getByText('Enter your feedback for Rice University.')).toBeInTheDocument()
        })
        expect(screen.queryByText('Select an answer for each criterion.')).not.toBeInTheDocument()
        expect(screen.queryByText('Select an option before submitting.')).not.toBeInTheDocument()
    })

    it('does not flag the feedback field on blur once it has content', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob('Rice University')
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        const editor = await screen.findByRole('textbox', { name: 'Code review feedback' })
        await user.click(editor)
        await setEditorText(editor, 'sample feedback body')
        await user.click(screen.getByTestId('code-evaluation-attention'))

        // The submit click awaits the same feedback validation, so its other errors showing means
        // the blur's validation has settled too.
        await user.click(screen.getByTestId('code-review-submit'))
        await waitFor(() => {
            expect(screen.getByText('Select an answer for each criterion.')).toBeInTheDocument()
            expect(screen.getByText('Select an option before submitting.')).toBeInTheDocument()
        })
        expect(screen.queryByText('Enter your feedback for Rice University.')).not.toBeInTheDocument()
        expect(editor).not.toHaveAttribute('aria-invalid', 'true')
    })

    it('flags all three fields when Submit is the click that leaves the empty feedback editor', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob('Rice University')
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await user.click(await screen.findByRole('textbox', { name: 'Code review feedback' }))
        await user.click(screen.getByTestId('code-review-submit'))

        await waitFor(() => {
            expect(screen.getByText('Select an answer for each criterion.')).toBeInTheDocument()
            expect(screen.getByText('Enter your feedback for Rice University.')).toBeInTheDocument()
            expect(screen.getByText('Select an option before submitting.')).toBeInTheDocument()
        })
    })

    it('scrolls to and focuses the first flagged field, reading top to bottom', async () => {
        const user = userEvent.setup()
        const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView')
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await user.click(screen.getByTestId('code-review-submit'))

        await waitFor(() => expect(document.activeElement).toBe(firstRadioIn('criteria-row-proposalAlignment')))
        expect(scrollIntoView).toHaveBeenCalled()
    })

    it('skips answered fields and focuses the decision group when only it is flagged', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await fillFeedback()
        await fillAllCriteria(user)
        await user.click(screen.getByTestId('code-review-submit'))

        await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('code-review-decision-approve')))
    })

    it('opens the non-destructive confirmation modal when submitting with needs-clarification', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await fillFeedback()
        await fillAllCriteria(user)
        await user.click(screen.getByTestId('code-review-decision-needs-clarification'))
        await user.click(screen.getByTestId('code-review-submit'))

        const dialog = await screen.findByRole('dialog')
        expect(dialog).toHaveTextContent('Request revision?')
        expect(dialog).toHaveTextContent(
            'Your feedback will be sent to Rice University so they can update their code and resubmit.',
        )
        expect(within(dialog).getByRole('button', { name: 'Request revision' })).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveAttribute('data-variant', 'outline')
    })

    it('opens the approve confirmation modal when submitting with approve', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await fillFeedback()
        await fillAllCriteria(user)
        await user.click(screen.getByTestId('code-review-decision-approve'))
        await user.click(screen.getByTestId('code-review-submit'))

        const dialog = await screen.findByRole('dialog')
        expect(dialog).toHaveTextContent('Approve code?')
        expect(dialog).toHaveTextContent('Your approval and feedback will be sent to Rice University')
        expect(within(dialog).getByRole('button', { name: 'Approve code' })).toHaveAttribute('data-variant', 'filled')
        // Mantine names no close button on its own, leaving the dismiss control unreachable by name.
        expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument()
    })

    it('records a needs-clarification decision with the feedback and criteria on confirm', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await fillFeedback()
        await fillAllCriteria(user)
        await user.click(screen.getByTestId('code-review-decision-needs-clarification'))
        await user.click(screen.getByTestId('code-review-submit'))

        const confirmButton = await screen.findByRole('button', { name: 'Request revision' })
        await user.click(confirmButton)
        await waitForPendingMutations()

        const decision = await db
            .selectFrom('studyReviewComment')
            .select(['decision', 'body', 'criteria'])
            .where('studyId', '=', study.id)
            .where('entryType', '=', 'DECISION')
            .executeTakeFirstOrThrow()
        expect(decision.decision).toBe('NEEDS-CLARIFICATION')
        expect(JSON.stringify(decision.body)).toContain('sample feedback body')
        expect(decision.criteria).toEqual({
            proposalAlignment: 'yes',
            agreementCompliance: 'yes',
            privacyProtection: 'yes',
        })
    })

    it('keeps the modal locked after the action resolves, while the navigation to the decided page is in flight', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await fillFeedback()
        await fillAllCriteria(user)
        await user.click(screen.getByTestId('code-review-decision-approve'))
        await user.click(screen.getByTestId('code-review-submit'))

        const dialog = await screen.findByRole('dialog')
        await user.click(within(dialog).getByRole('button', { name: 'Approve code' }))
        await waitForPendingMutations()

        expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
        expect(within(dialog).getByRole('button', { name: 'Submitting' })).toBeDisabled()
        expect(within(dialog).queryByRole('button', { name: 'Close' })).not.toBeInTheDocument()
        expect(screen.getByTestId('code-review-submit')).toBeDisabled()
    })

    it('closes a stale page with the decided notice when the code was decided elsewhere', async () => {
        const user = userEvent.setup()
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        await fillFeedback()
        await fillAllCriteria(user)
        await user.click(screen.getByTestId('code-review-decision-approve'))
        await user.click(screen.getByTestId('code-review-submit'))
        const dialog = await screen.findByRole('dialog')

        // Another reviewer approves while this tab's confirmation is open.
        await insertTestJobStatus(job.id, 'CODE-APPROVED', { userId: study.researcherId })
        await user.click(within(dialog).getByRole('button', { name: 'Approve code' }))
        await waitForPendingMutations()

        await waitFor(() =>
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: REVIEW_DECIDED_NOTIFICATION_ID,
                    'data-toast-kind': 'info',
                    title: 'Decision submitted',
                    message:
                        'A decision has already been submitted for this review. No further edits are allowed at this point.',
                }),
            ),
        )
        expect(notifications.show).not.toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Decision could not be submitted' }),
        )
        expect(memoryRouter.asPath).toBe(Routes.studyReviewCode({ orgSlug, studyId: study.id }))
        const decisions = await db
            .selectFrom('studyReviewComment')
            .select('id')
            .where('studyId', '=', study.id)
            .where('entryType', '=', 'DECISION')
            .execute()
        expect(decisions).toEqual([])
    })

    it('renders "Previous step" as a subtle link to the decided proposal and "Submit decision" as the action', async () => {
        const { study, job, orgSlug, previousHref, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )

        const previous = screen.getByRole('link', { name: /previous step/i })
        expect(previous).toHaveAttribute('href', previousHref)
        expect(previous).toHaveAttribute('data-variant', 'subtle')
        expect(screen.getByTestId('code-review-submit')).toHaveTextContent('Submit decision')
        expect(screen.queryByRole('button', { name: /^back$/i })).not.toBeInTheDocument()
    })

    it('keeps "Previous step" when the review is closed', async () => {
        const { study, job, orgSlug, previousHref, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-APPROVED" nav={nav} />,
        )

        expect(screen.getByTestId('code-review-closed-alert')).toBeInTheDocument()
        expect(screen.getByRole('link', { name: /previous step/i })).toHaveAttribute('href', previousHref)
        expect(screen.queryByTestId('code-review-submit')).not.toBeInTheDocument()
    })
})

describe('CodeReviewClient decision draft (OTTER-947)', () => {
    const renderClient = async () => {
        const { study, job, orgSlug, nav } = await setupValidReviewableJob()
        renderWithProviders(
            <CodeReviewClient orgSlug={orgSlug} study={study} job={job} latestJobStatus="CODE-SUBMITTED" nav={nav} />,
        )
        return { provider: await editorProviderFor(codeReviewFeedbackDocName(job.id)), studyId: study.id }
    }

    const recordedDecision = async (studyId: string) => {
        const row = await db
            .selectFrom('studyReviewComment')
            .select('decision')
            .where('studyId', '=', studyId)
            .where('entryType', '=', 'DECISION')
            .executeTakeFirstOrThrow()
        return row.decision
    }

    const openDialogWithRestoredApprove = async () => {
        const user = userEvent.setup()
        const { provider, studyId } = await renderClient()
        provider.document.getMap(CODE_DECISION_MAP_NAME).set('decision', 'approve')
        syncEditorProvider(provider)
        await waitFor(() => expect(screen.getByTestId('code-review-decision-approve')).toBeChecked())

        await fillFeedback()
        await fillAllCriteria(user)
        await user.click(screen.getByTestId('code-review-submit'))
        const dialog = await screen.findByRole('dialog')
        return { user, provider, studyId, dialog }
    }

    it('restores the decision saved in the review document after a reload', async () => {
        const { provider } = await renderClient()
        provider.document.getMap(CODE_DECISION_MAP_NAME).set('decision', 'needs-clarification')

        syncEditorProvider(provider)

        await waitFor(() => expect(screen.getByTestId('code-review-decision-needs-clarification')).toBeChecked())
        expect(screen.getByTestId('code-review-decision-approve')).not.toBeChecked()
    })

    it('writes the chosen decision into the review document', async () => {
        const user = userEvent.setup()
        const { provider } = await renderClient()
        syncEditorProvider(provider)

        await user.click(screen.getByTestId('code-review-decision-approve'))

        await waitFor(() => expect(provider.document.getMap(CODE_DECISION_MAP_NAME).get('decision')).toBe('approve'))
    })

    it('keeps the criteria and the decision apart in the document', async () => {
        const { provider } = await renderClient()
        provider.document.getMap('evaluationCriteria').set('proposalAlignment', 'no')
        provider.document.getMap(CODE_DECISION_MAP_NAME).set('decision', 'approve')

        syncEditorProvider(provider)

        const row = screen.getByTestId('criteria-row-proposalAlignment')
        await waitFor(() => expect(row.querySelector('input[type="radio"][value="no"]')).toBeChecked())
        expect(screen.getByTestId('code-review-decision-approve')).toBeChecked()
    })

    it('submits the restored decision', async () => {
        const { user, studyId, dialog } = await openDialogWithRestoredApprove()
        expect(dialog).toHaveTextContent('Approve code?')

        await user.click(within(dialog).getByRole('button', { name: 'Approve code' }))
        await waitForPendingMutations()

        expect(await recordedDecision(studyId)).toBe('APPROVE')
    })

    it('submits the decision the dialog opened with when a peer changes the draft', async () => {
        const { user, provider, studyId, dialog } = await openDialogWithRestoredApprove()

        act(() => {
            provider.document.getMap(CODE_DECISION_MAP_NAME).set('decision', 'needs-clarification')
        })
        await waitFor(() => expect(screen.getByTestId('code-review-decision-needs-clarification')).toBeChecked())

        expect(dialog).toHaveTextContent('Approve code?')
        await user.click(within(dialog).getByRole('button', { name: 'Approve code' }))
        await waitForPendingMutations()

        expect(await recordedDecision(studyId)).toBe('APPROVE')
    })
})
