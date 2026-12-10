import { lexicalJson } from '@/lib/lexical'
import { type CodeReviewFeedbackEntry } from '@/server/actions/review-feedback.actions'
import { getStudyAction, type SelectedStudy } from '@/server/actions/study.actions'
import { isSubmittedStudy, type Submitted } from '@/schema/study'
import {
    actionResult,
    appendCodeResubmission,
    beforeAll,
    db,
    editorProviderFor,
    insertTestStudyJobData,
    mockSessionWithTestData,
    preloadEditor,
    renderRefreshable,
    renderWithProviders,
    screen,
    syncEditorProvider,
    type Mock,
    userEvent,
    waitFor,
} from '@/tests/unit.helpers'
import dayjs from 'dayjs'
import { useParams } from 'next/navigation'
import { beforeEach, describe, expect, it } from 'vitest'
import { STATUS_ALERT_SEPARATOR } from '@/components/study/status-alert'
import { codeReviewFeedbackDocName } from '@/lib/collaboration-documents'
import { CodeReview } from './code-review'
import { CODE_DECISION_MAP_NAME } from './code-review-feedback-section'

const ORG_SLUG = 'test-org'

beforeAll(preloadEditor)

const ROUND_1_DATE = new Date('2026-04-02T10:00:00Z')
const ROUND_2_DATE = new Date('2026-04-06T10:00:00Z')

const buildEntry = (overrides: Partial<CodeReviewFeedbackEntry> = {}): CodeReviewFeedbackEntry =>
    ({
        id: overrides.id ?? 'code-entry-1',
        authorId: overrides.authorId ?? 'author-1',
        authorName: overrides.authorName ?? 'Reviewer One',
        entryType: overrides.entryType ?? 'REVIEWER-FEEDBACK',
        decision: overrides.decision === undefined ? 'NEEDS-CLARIFICATION' : overrides.decision,
        body: overrides.body ?? JSON.parse(lexicalJson('Reviewer comments go here.')),
        criteria: overrides.criteria ?? null,
        createdAt: overrides.createdAt ?? ROUND_1_DATE,
        version: overrides.version ?? 1,
    }) as CodeReviewFeedbackEntry

describe('CodeReview', () => {
    let study: Submitted<SelectedStudy>
    let jobId: string
    let jobCreatedAt: Date

    beforeEach(async () => {
        const { org, user } = await mockSessionWithTestData({ orgSlug: ORG_SLUG, orgType: 'enclave' })
        const { study: dbStudy, latestJobWithStatus } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
            title: 'Effect of Reading Comprehension Tools',
        })
        const loaded = actionResult(await getStudyAction({ studyId: dbStudy.id }))
        if (!isSubmittedStudy(loaded)) throw new Error('test fixture must be a submitted study')
        study = loaded
        jobId = latestJobWithStatus.id
        jobCreatedAt = latestJobWithStatus.createdAt
        ;(useParams as Mock).mockReturnValue({ orgSlug: ORG_SLUG, studyId: study.id })
    })

    describe('first submission (entries empty)', () => {
        it('renders the H1 page title "Study proposal"', async () => {
            renderWithProviders(await CodeReview({ orgSlug: ORG_SLUG, study, entries: [], nav: {} }))

            expect(
                screen.getByRole('heading', { level: 1, name: `${study.title} — Step 2: Review code` }),
            ).toBeInTheDocument()
        })

        it('renders the STEP 2 sub-label and the section heading', async () => {
            renderWithProviders(await CodeReview({ orgSlug: ORG_SLUG, study, entries: [], nav: {} }))

            expect(screen.getByText('Step 2')).toBeInTheDocument()
            expect(screen.getByRole('heading', { name: 'Review code', level: 2 })).toBeInTheDocument()
        })

        it('does not render the study title in the section header', async () => {
            renderWithProviders(await CodeReview({ orgSlug: ORG_SLUG, study, entries: [], nav: {} }))

            expect(screen.getByTestId('proposal-section-header')).not.toHaveTextContent(study.title!)
        })

        it('dates the banner title from the latest job createdAt', async () => {
            renderWithProviders(await CodeReview({ orgSlug: ORG_SLUG, study, entries: [], nav: {} }))

            const formatted = dayjs(jobCreatedAt).format('MMM DD, YYYY')
            expect(screen.getByTestId('status-alert')).toHaveTextContent(`${STATUS_ALERT_SEPARATOR} ${formatted}`)
        })

        it('renders the action banner with the first-submission title', async () => {
            renderWithProviders(await CodeReview({ orgSlug: ORG_SLUG, study, entries: [], nav: {} }))

            const banner = screen.getByTestId('status-alert')
            const labName = study.submittingLabName
            expect(banner).toHaveAttribute('data-variant', 'action')
            expect(banner).toHaveTextContent(`New code submitted by ${labName}`)
            expect(banner).toHaveTextContent('Review the code files and AI summary')
            expect(banner).not.toHaveTextContent('Revised code submitted')

            const strongs = banner.querySelectorAll('strong')
            for (const strong of strongs) {
                expect(strong.textContent ?? '').not.toContain(labName)
            }
        })

        it('does not render a Feedback and notes section', async () => {
            renderWithProviders(await CodeReview({ orgSlug: ORG_SLUG, study, entries: [], nav: {} }))

            expect(screen.queryByTestId('feedback-and-notes-section')).not.toBeInTheDocument()
        })

        it('keeps the first two submission details visible when the section collapses', async () => {
            renderWithProviders(await CodeReview({ orgSlug: ORG_SLUG, study, entries: [], nav: {} }))

            expect(screen.getByTestId('submitted-code-section')).toBeVisible()
            expect(screen.getByTestId('submitted-code-datasets')).toBeVisible()
            expect(screen.getByTestId('security-scan-results')).toBeVisible()
            expect(screen.getByTestId('ai-summary')).toBeVisible()

            const user = userEvent.setup()
            await user.click(screen.getByTestId('study-code-toggle-collapse'))

            await waitFor(() => expect(screen.getByTestId('ai-summary')).not.toBeVisible())
            expect(screen.getByTestId('submitted-code-section')).toBeVisible()
            expect(screen.getByTestId('submitted-code-datasets')).toBeVisible()
            expect(screen.getByTestId('security-scan-results')).toBeVisible()
            expect(screen.getByTestId('study-code-viewer')).not.toBeVisible()
            const opener = screen.getByTestId('study-code-toggle')
            expect(opener).toHaveTextContent('View full submission details')
            expect(screen.getByTestId('submitted-code-section')).toContainElement(opener)
            expect(
                screen.getByTestId('security-scan-results').compareDocumentPosition(opener) &
                    Node.DOCUMENT_POSITION_FOLLOWING,
            ).toBeTruthy()
            expect(opener).toHaveFocus()

            await user.click(opener)

            await waitFor(() => expect(screen.getByTestId('ai-summary')).toBeVisible())
            expect(screen.getByTestId('submitted-code-section')).toBeVisible()
            expect(screen.getByTestId('submitted-code-section').parentElement).toHaveFocus()
            expect(screen.getByTestId('study-code-toggle-collapse')).toHaveTextContent('Hide full submission details')
        })
    })

    describe('resubmission (prior entries present)', () => {
        // On a resubmission the prior round's reviewer decision and this round's note both
        // surface as feedback entries.
        const reviewerEntry = buildEntry({
            id: 'reviewer-v1',
            authorName: 'Jessica Walters',
            entryType: 'REVIEWER-FEEDBACK',
            decision: 'NEEDS-CLARIFICATION',
            createdAt: ROUND_1_DATE,
            version: 1,
        })
        const resubmissionNote = buildEntry({
            id: 'note-v2',
            authorName: 'Debshilla Basu Mallick',
            entryType: 'RESUBMISSION-NOTE',
            decision: null,
            body: JSON.parse(lexicalJson('All feedback has been reviewed and addressed.')),
            criteria: null,
            createdAt: ROUND_2_DATE,
            version: 2,
        })
        const resubmissionEntries: CodeReviewFeedbackEntry[] = [resubmissionNote, reviewerEntry]

        // Round comes from the job's stored round; seed a real change-request + resubmit.
        beforeEach(async () => {
            const job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .orderBy('createdAt', 'desc')
                .executeTakeFirstOrThrow()
            await appendCodeResubmission(job.id, jobCreatedAt)
        })

        it('switches the banner title to the revised wording', async () => {
            renderWithProviders(
                await CodeReview({
                    orgSlug: ORG_SLUG,
                    study,
                    entries: resubmissionEntries,
                    nav: {},
                }),
            )

            const banner = screen.getByTestId('status-alert')
            const labName = study.submittingLabName
            expect(banner).toHaveTextContent(`Revised code submitted by ${labName}`)
            expect(banner).not.toHaveTextContent('New code submitted')
        })

        it('reflects the resubmission version in the section heading', async () => {
            renderWithProviders(
                await CodeReview({
                    orgSlug: ORG_SLUG,
                    study,
                    entries: resubmissionEntries,
                    nav: {},
                }),
            )

            expect(screen.getByRole('heading', { name: 'Review code v2.0', level: 2 })).toBeInTheDocument()
            expect(screen.queryByRole('heading', { name: 'Review code', level: 2 })).not.toBeInTheDocument()
        })

        it('renders a Feedback and notes section showing both prior and current entries', async () => {
            renderWithProviders(
                await CodeReview({
                    orgSlug: ORG_SLUG,
                    study,
                    entries: resubmissionEntries,
                    nav: {},
                }),
            )

            const section = screen.getByTestId('feedback-and-notes-section')
            expect(section).toBeInTheDocument()
            expect(section).toHaveTextContent('Reviewer feedback (v1.0)')
            expect(section).toHaveTextContent('Resubmission note (v2.0)')
            expect(section).toHaveTextContent('Jessica Walters')
            expect(section).toHaveTextContent('Debshilla Basu Mallick')
        })

        it('shows only the latest 2 Feedback and notes entries until View all is clicked', async () => {
            const user = userEvent.setup()
            const fourEntries = [
                buildEntry({ ...resubmissionNote, id: 'note-v3', version: 3 }),
                buildEntry({ ...reviewerEntry, id: 'reviewer-v2', version: 2 }),
                ...resubmissionEntries,
            ]
            renderWithProviders(
                await CodeReview({
                    orgSlug: ORG_SLUG,
                    study,
                    entries: fourEntries,
                    nav: {},
                }),
            )

            const section = screen.getByTestId('feedback-and-notes-section')
            expect(section).toHaveTextContent('Resubmission note (v3.0)')
            expect(section).not.toHaveTextContent('Resubmission note (v2.0)')

            await user.click(screen.getByRole('button', { name: 'View all notes and feedback' }))

            expect(section).toHaveTextContent('Resubmission note (v2.0)')
            expect(section).toHaveTextContent('Reviewer feedback (v1.0)')
        })

        it('positions Feedback and notes between Submission details and Code evaluation', async () => {
            renderWithProviders(
                await CodeReview({
                    orgSlug: ORG_SLUG,
                    study,
                    entries: resubmissionEntries,
                    nav: {},
                }),
            )

            const stepHeader = screen.getByTestId('proposal-section-header')
            const feedback = screen.getByTestId('feedback-and-notes-section')
            const submittedCode = screen.getByTestId('submitted-code-section')
            const evaluation = screen.getByTestId('code-evaluation-section')
            expect(stepHeader.compareDocumentPosition(submittedCode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
            expect(submittedCode.compareDocumentPosition(feedback) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
            expect(feedback.compareDocumentPosition(evaluation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        })

        it('collapses the AI summary and code files by default on resubmission', async () => {
            const job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .orderBy('createdAt', 'desc')
                .executeTakeFirstOrThrow()
            await db
                .insertInto('studyJobFile')
                .values({
                    studyJobId: job.id,
                    name: 'main.R',
                    path: `${study.submittedByOrgSlug}/${study.id}/${job.id}/main.R`,
                    fileType: 'MAIN-CODE',
                })
                .execute()

            renderWithProviders(
                await CodeReview({
                    orgSlug: ORG_SLUG,
                    study,
                    entries: resubmissionEntries,
                    nav: {},
                }),
            )

            const toggle = screen.getByTestId('study-code-toggle')
            expect(toggle).toHaveAttribute('aria-expanded', 'false')
            expect(toggle).toHaveTextContent('View full submission details')
            expect(screen.getByTestId('submitted-code-section')).toContainElement(toggle)
            expect(screen.getByTestId('submitted-code-section')).toBeVisible()
            expect(screen.getByTestId('submitted-code-datasets')).toBeVisible()
            expect(screen.getByTestId('security-scan-results')).toBeVisible()
            expect(screen.getByTestId('ai-summary')).not.toBeVisible()
            expect(screen.getByTestId('study-code-viewer')).not.toBeVisible()
        })
    })

    describe('decision draft across rounds (OTTER-947)', () => {
        it('starts the next round with no decision when the page refreshes into it', async () => {
            const user = userEvent.setup()
            const page = async () => CodeReview({ orgSlug: ORG_SLUG, study, entries: [], nav: {} })
            const { refresh } = renderRefreshable(await page())
            syncEditorProvider(await editorProviderFor(codeReviewFeedbackDocName(jobId)))
            await user.click(screen.getByTestId('code-review-decision-approve'))

            await appendCodeResubmission(jobId, jobCreatedAt)
            const previous = await editorProviderFor(codeReviewFeedbackDocName(jobId))
            refresh(await page())
            // The round's document keeps its name, so wait for the remounted editor's own provider.
            const next = await waitFor(async () => {
                const provider = await editorProviderFor(codeReviewFeedbackDocName(jobId))
                expect(provider).not.toBe(previous)
                return provider
            })
            syncEditorProvider(next)

            await waitFor(() => expect(screen.getByTestId('code-review-decision-approve')).not.toBeChecked())
            expect(next.document.getMap(CODE_DECISION_MAP_NAME).size).toBe(0)
        })
    })
})
