import { getStudyAction, type SelectedStudy } from '@/server/actions/study.actions'
import { isSubmittedStudy, type Submitted } from '@/schema/study'
import {
    act,
    actionResult,
    beforeAll,
    db,
    editorProviderFor,
    insertTestStudyJobData,
    mockSessionWithTestData,
    preloadEditor,
    renderRefreshable,
    renderWithProviders,
    screen,
    setEditorText,
    syncEditorProvider,
    userEvent,
    waitFor,
    waitForPendingMutations,
    within,
    type Mock,
} from '@/tests/unit.helpers'
import { lexicalJson } from '@/lib/lexical'
import { PROPOSAL_DECISION_MAP_NAME, reviewFeedbackDocNameForVersion } from '@/lib/collaboration-documents'
import { memoryRouter } from 'next-router-mock'
import { useParams } from 'next/navigation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { DecisionConfirmationModal } from './decision-confirmation-modal'
import type { Decision } from '@/lib/review-decision'
import { ProposalReviewView } from './proposal-review-view'

beforeAll(preloadEditor)

describe('ProposalReviewView', () => {
    let study: Submitted<SelectedStudy>

    beforeEach(async () => {
        memoryRouter.setCurrentUrl('/')
        const { org, user } = await mockSessionWithTestData({ orgSlug: 'test-org', orgType: 'enclave' })
        const { study: dbStudy } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'PENDING-REVIEW',
            title: 'Test Study Title',
        })
        const loaded = actionResult(await getStudyAction({ studyId: dbStudy.id }))
        if (!isSubmittedStudy(loaded)) throw new Error('test fixture must be a submitted study')
        study = loaded
        ;(useParams as Mock).mockReturnValue({ orgSlug: 'test-org', studyId: study.id })
    })

    it('renders all sections', () => {
        renderWithProviders(<ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />)

        expect(screen.getByTestId('proposal-section')).toBeInTheDocument()
        expect(screen.getByTestId('review-feedback-section')).toBeInTheDocument()
        expect(screen.getByTestId('review-decision-section')).toBeInTheDocument()
    })

    it('renders the page title', () => {
        renderWithProviders(<ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />)

        expect(
            screen.getByRole('heading', { level: 1, name: `${study.title} — Step 1: Review proposal` }),
        ).toBeInTheDocument()
    })

    it('does not repeat the study title in the proposal section header', () => {
        renderWithProviders(<ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />)

        // Scoped to the section: the page h1 also carries the title (OTTER-619).
        expect(screen.getByTestId('proposal-section-header')).not.toHaveTextContent(study.title!)
    })

    it('does not render a back button', () => {
        renderWithProviders(<ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />)

        expect(screen.queryByRole('button', { name: /Back/ })).not.toBeInTheDocument()
    })

    it('renders submit decision as enabled initially', () => {
        renderWithProviders(<ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />)

        expect(screen.getByRole('button', { name: 'Submit decision' })).toBeEnabled()
    })

    describe('needs-clarification', () => {
        it('renders the request revision option as selectable', async () => {
            const user = userEvent.setup()
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />,
            )

            const requestRevision = screen.getByRole('radio', { name: /Request revision/ })
            expect(requestRevision).not.toBeDisabled()

            await user.click(requestRevision)
            expect(requestRevision).toBeChecked()
        })

        it('keeps submit enabled when needs-clarification is selected without valid feedback', async () => {
            const user = userEvent.setup()
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />,
            )

            await user.click(screen.getByRole('radio', { name: /Request revision/ }))

            expect(screen.getByRole('button', { name: 'Submit decision' })).toBeEnabled()
        })
    })

    describe('decision draft (OTTER-947)', () => {
        const renderView = async () => {
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />,
            )
            return editorProviderFor(reviewFeedbackDocNameForVersion(study.id, 1))
        }

        it('starts the next version with no decision when the page refreshes into it', async () => {
            const user = userEvent.setup()
            const view = (reviewVersion: number) => (
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={reviewVersion} />
            )
            const { refresh } = renderRefreshable(view(1))
            syncEditorProvider(await editorProviderFor(reviewFeedbackDocNameForVersion(study.id, 1)))
            await user.click(screen.getByRole('radio', { name: /Request revision/ }))

            refresh(view(2))
            const next = await editorProviderFor(reviewFeedbackDocNameForVersion(study.id, 2))
            syncEditorProvider(next)

            await waitFor(() => expect(screen.getByRole('radio', { name: /Request revision/ })).not.toBeChecked())
            expect(next.document.getMap(PROPOSAL_DECISION_MAP_NAME).size).toBe(0)
        })

        it('restores the decision saved in the review document after a reload', async () => {
            const provider = await renderView()
            provider.document.getMap(PROPOSAL_DECISION_MAP_NAME).set('decision', 'reject')

            syncEditorProvider(provider)

            await waitFor(() => expect(screen.getByRole('radio', { name: /Decline and end study/ })).toBeChecked())
            expect(screen.getByRole('radio', { name: /Request revision/ })).not.toBeChecked()
        })

        it('writes the chosen decision into the review document', async () => {
            const user = userEvent.setup()
            const provider = await renderView()
            syncEditorProvider(provider)

            await user.click(screen.getByRole('radio', { name: /Request revision/ }))

            await waitFor(() =>
                expect(provider.document.getMap(PROPOSAL_DECISION_MAP_NAME).get('decision')).toBe(
                    'needs-clarification',
                ),
            )
        })

        it('submits the decision the dialog opened with when a peer changes the draft', async () => {
            const user = userEvent.setup()
            const provider = await renderView()
            provider.document.getMap(PROPOSAL_DECISION_MAP_NAME).set('decision', 'approve')
            syncEditorProvider(provider)
            await waitFor(() => expect(screen.getByRole('radio', { name: /Approve/ })).toBeChecked())
            await setEditorText(
                await screen.findByRole('textbox', { name: 'Initial request review feedback' }),
                'sample feedback body',
            )
            await user.click(screen.getByRole('button', { name: 'Submit decision' }))
            const dialog = await screen.findByRole('dialog')

            act(() => {
                provider.document.getMap(PROPOSAL_DECISION_MAP_NAME).set('decision', 'reject')
            })
            await waitFor(() => expect(screen.getByRole('radio', { name: /Decline and end study/ })).toBeChecked())

            expect(dialog).toHaveTextContent('Approve proposal?')
            expect(dialog).not.toHaveTextContent('Decline proposal?')
            await user.click(within(dialog).getByRole('button', { name: 'Approve proposal' }))
            await waitForPendingMutations()

            const recorded = await db
                .selectFrom('studyProposalComment')
                .select('decision')
                .where('studyId', '=', study.id)
                .where('entryType', '=', 'REVIEWER-FEEDBACK')
                .executeTakeFirstOrThrow()
            expect(recorded.decision).toBe('APPROVE')
        })
    })

    // Submit-wiring coverage lives in server/actions/study.actions.test.ts until OTTER-491
    // replaces the feedback Skeleton with a real editor.

    describe('round-N history (prior entries)', () => {
        it('does not render the feedback-and-notes section when there is no prior history', () => {
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />,
            )

            expect(screen.queryByTestId('feedback-and-notes-section')).not.toBeInTheDocument()
        })

        it('renders prior entries as read-only history above the editor when reviewVersion > 1', () => {
            const priorEntries = [
                {
                    id: 'entry-1',
                    authorId: 'user-1',
                    authorRole: 'REVIEWER',
                    entryType: 'REVIEWER-FEEDBACK',
                    decision: 'NEEDS-CLARIFICATION',
                    body: JSON.parse(lexicalJson('Round 1 reviewer feedback body.')),
                    createdAt: new Date('2026-05-01'),
                    version: 1,
                    authorName: 'Alice Reviewer',
                },
                {
                    id: 'entry-2',
                    authorId: 'user-2',
                    authorRole: 'RESEARCHER',
                    entryType: 'RESUBMISSION-NOTE',
                    decision: null,
                    body: JSON.parse(lexicalJson('Researcher resubmission note.')),
                    createdAt: new Date('2026-05-05'),
                    version: 2,
                    authorName: 'Bob Researcher',
                },
            ] as unknown as React.ComponentProps<typeof ProposalReviewView>['priorEntries']

            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={priorEntries} reviewVersion={2} />,
            )

            expect(screen.getByTestId('feedback-and-notes-section')).toBeInTheDocument()
            expect(screen.getByTestId('review-feedback-section')).toHaveTextContent('Decision')
            expect(screen.queryByText('Round 2 review')).not.toBeInTheDocument()
        })
    })

    describe('DecisionConfirmationModal', () => {
        const labName = 'Test Research Lab'

        it('renders approve modal with decision-specific title, body, and CTA', () => {
            renderWithProviders(
                <DecisionConfirmationModal
                    decision="approve"
                    labName={labName}
                    onClose={() => {}}
                    onConfirm={() => {}}
                    isPending={false}
                />,
            )

            const dialog = screen.getByRole('dialog')
            expect(dialog).toHaveTextContent('Approve proposal?')
            expect(dialog).toHaveTextContent(
                `Your approval and feedback will be sent to ${labName}. You will not be able to make changes after approving.`,
            )
            expect(screen.getByRole('button', { name: 'Approve proposal' })).toBeInTheDocument()
        })

        it('renders request-revision modal with decision-specific title, body, and CTA', () => {
            renderWithProviders(
                <DecisionConfirmationModal
                    decision="needs-clarification"
                    labName={labName}
                    onClose={() => {}}
                    onConfirm={() => {}}
                    isPending={false}
                />,
            )

            const dialog = screen.getByRole('dialog')
            expect(dialog).toHaveTextContent('Request revision?')
            expect(dialog).toHaveTextContent(
                `Your feedback will be sent to ${labName} so they can update and resubmit.`,
            )
            expect(dialog).toHaveTextContent("You'll be notified when the revised proposal is ready for review.")
            expect(screen.getByRole('button', { name: 'Request revision' })).toBeInTheDocument()
        })

        it('renders decline modal with decision-specific title, body, and CTA', () => {
            renderWithProviders(
                <DecisionConfirmationModal
                    decision="reject"
                    labName={labName}
                    onClose={() => {}}
                    onConfirm={() => {}}
                    isPending={false}
                />,
            )

            const dialog = screen.getByRole('dialog')
            expect(dialog).toHaveTextContent('Decline proposal?')
            expect(dialog).toHaveTextContent(
                `Your decision and feedback will be sent to ${labName}. Declining ends this study and cannot be undone.`,
            )
            expect(screen.getByRole('button', { name: 'Decline and end study' })).toBeInTheDocument()
        })

        it('renders nothing when decision is null', () => {
            renderWithProviders(
                <DecisionConfirmationModal
                    decision={null}
                    labName={labName}
                    onClose={() => {}}
                    onConfirm={() => {}}
                    isPending={false}
                />,
            )

            expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        })

        it('disables both buttons and shows a loading state while submission is pending', () => {
            renderWithProviders(
                <DecisionConfirmationModal
                    decision="approve"
                    labName={labName}
                    onClose={() => {}}
                    onConfirm={() => {}}
                    isPending
                />,
            )

            expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
            expect(screen.getByRole('button', { name: 'Submitting' })).toBeDisabled()
        })

        it('each decision renders its own distinct CTA label', () => {
            const decisions: Decision[] = ['approve', 'needs-clarification', 'reject']
            const expectedLabels = ['Approve proposal', 'Request revision', 'Decline and end study']

            decisions.forEach((decision, i) => {
                const { unmount } = renderWithProviders(
                    <DecisionConfirmationModal
                        decision={decision}
                        labName={labName}
                        onClose={() => {}}
                        onConfirm={() => {}}
                        isPending={false}
                    />,
                )

                expect(screen.getByRole('button', { name: expectedLabels[i] })).toBeInTheDocument()
                unmount()
            })
        })

        // Mantine returns focus only from a modal that stays mounted through the close.
        it.each([
            ['Escape', () => userEvent.keyboard('{Escape}')],
            ['Cancel', () => userEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
        ])('returns focus to Submit decision after closing with %s', async (_, close) => {
            const Harness = () => {
                const [confirming, setConfirming] = useState<Decision | null>(null)
                return (
                    <>
                        <button onClick={() => setConfirming('approve')}>Submit decision</button>
                        <DecisionConfirmationModal
                            decision={confirming}
                            labName={labName}
                            onClose={() => setConfirming(null)}
                            onConfirm={() => {}}
                            isPending={false}
                        />
                    </>
                )
            }
            renderWithProviders(<Harness />)
            const trigger = screen.getByRole('button', { name: 'Submit decision' })

            await userEvent.click(trigger)
            await screen.findByRole('dialog')
            await close()

            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
            await waitFor(() => expect(trigger).toHaveFocus())
        })
    })

    describe('decision card layout', () => {
        it('sits the feedback and the radios in one card, 24px apart', () => {
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />,
            )

            const card = screen.getByTestId('decision-card-body')
            // spacing.lg is 1.5rem, i.e. the 24px the ticket asks for, now via the token.
            expect(card.style.getPropertyValue('--stack-gap')).toBe('var(--mantine-spacing-lg)')

            const feedback = screen.getByTestId('review-feedback-section')
            const decision = screen.getByTestId('review-decision-section')
            expect(feedback.parentElement).toBe(card)
            expect(decision.parentElement).toBe(card)
            expect(feedback.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        })
    })

    describe('scroll to first invalid field on submit', () => {
        it('scrolls to and focuses the feedback editor when submitting with everything empty', async () => {
            const user = userEvent.setup()
            const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView')
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />,
            )
            const editor = await screen.findByRole('textbox', { name: /feedback/i })

            await user.click(screen.getByRole('button', { name: 'Submit decision' }))

            // Feedback sits above the radios, so it wins even though both are flagged.
            await waitFor(() => expect(document.activeElement).toBe(editor))
            expect(scrollIntoView).toHaveBeenCalled()
        })
    })

    describe('simultaneous errors and re-click', () => {
        it('displays both feedback and decision errors simultaneously when both fields are empty', async () => {
            const user = userEvent.setup()
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />,
            )

            await user.click(screen.getByRole('button', { name: 'Submit decision' }))

            await waitFor(() => {
                expect(
                    screen.getByText(`Enter your decision for ${study.submittingLabName} before submitting.`),
                ).toBeInTheDocument()
                expect(screen.getByText('Select an option before submitting.')).toBeInTheDocument()
            })
        })

        it('does not duplicate errors on repeated Submit clicks', async () => {
            const user = userEvent.setup()
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />,
            )

            await user.click(screen.getByRole('button', { name: 'Submit decision' }))
            await waitFor(() => expect(screen.getByText('Select an option before submitting.')).toBeInTheDocument())

            await user.click(screen.getByRole('button', { name: 'Submit decision' }))

            expect(screen.getAllByText('Select an option before submitting.')).toHaveLength(1)
            expect(
                screen.getAllByText(`Enter your decision for ${study.submittingLabName} before submitting.`),
            ).toHaveLength(1)
        })
    })

    describe('form state after validation error', () => {
        it('preserves the radio selection after a validation error', async () => {
            const user = userEvent.setup()
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={study} priorEntries={[]} reviewVersion={1} />,
            )

            await user.click(screen.getByRole('radio', { name: /Approve/ }))
            await user.click(screen.getByRole('button', { name: 'Submit decision' }))

            await waitFor(() =>
                expect(
                    screen.getByText(`Enter your decision for ${study.submittingLabName} before submitting.`),
                ).toBeInTheDocument(),
            )

            expect(screen.getByRole('radio', { name: /Approve/ })).toBeChecked()
        })
    })

    describe('already-decided guard', () => {
        it('hides decision section and action bar when study is APPROVED', () => {
            const approvedStudy = { ...study, status: 'APPROVED' as const }
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={approvedStudy} priorEntries={[]} reviewVersion={1} />,
            )

            expect(screen.queryByTestId('review-decision-section')).not.toBeInTheDocument()
            expect(screen.queryByRole('button', { name: 'Submit decision' })).not.toBeInTheDocument()
        })

        it('hides decision section and action bar when study is REJECTED', () => {
            const rejectedStudy = { ...study, status: 'REJECTED' as const }
            renderWithProviders(
                <ProposalReviewView orgSlug="test-org" study={rejectedStudy} priorEntries={[]} reviewVersion={1} />,
            )

            expect(screen.queryByTestId('review-decision-section')).not.toBeInTheDocument()
            expect(screen.queryByRole('button', { name: 'Submit decision' })).not.toBeInTheDocument()
        })

        it('hides decision section and action bar when study is CHANGE-REQUESTED', () => {
            const clarificationStudy = { ...study, status: 'CHANGE-REQUESTED' as const }
            renderWithProviders(
                <ProposalReviewView
                    orgSlug="test-org"
                    study={clarificationStudy}
                    priorEntries={[]}
                    reviewVersion={1}
                />,
            )

            expect(screen.queryByTestId('review-decision-section')).not.toBeInTheDocument()
            expect(screen.queryByRole('button', { name: 'Submit decision' })).not.toBeInTheDocument()
        })
    })
})
