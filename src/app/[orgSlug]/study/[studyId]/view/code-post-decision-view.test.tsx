import { describe, expect, it, vi } from 'vitest'
import { useParams } from 'next/navigation'
import { memoryRouter } from 'next-router-mock'
import type { Route } from 'next'
import {
    actionResult,
    db,
    insertTestJobStatus,
    insertTestStudyJobData,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    within,
    type Mock,
} from '@/tests/unit.helpers'
import { lexicalJson } from '@/lib/lexical'
import { getStudyAction, type SelectedStudy } from '@/server/actions/study.actions'
import { type CodeReviewFeedbackEntry } from '@/server/actions/review-feedback.actions'
import { isSubmittedStudy, type Submitted } from '@/schema/study'
import { latestJobForStudy, type LatestJobForStudy } from '@/server/db/queries'
import type { StepNav } from '@/lib/study-screen'
import { STATUS_ALERT_SEPARATOR } from '@/components/study/status-alert'
import { CodePostDecisionView } from './code-post-decision-view'

// Which buttons a decision earns is resolveStepNav's job (see lib/study-screen/nav.test.ts); this
// view only has to render the nav it is handed.
const NAV: StepNav = {
    back: { label: 'Previous step', href: '/prev' as Route, variant: 'subtle', testId: 'cta-previous-step' },
    forward: {
        label: 'Back to my studies',
        href: '/dashboard' as Route,
        variant: 'solid',
        testId: 'cta-back-to-my-studies',
    },
}

vi.mock('@/server/storage', async () => {
    const actual = await vi.importActual<typeof import('@/server/storage')>('@/server/storage')
    return {
        ...actual,
        fetchFileContents: vi.fn(async () => new Blob(['print("hello from main.R")\n'])),
    }
})

const ORG_SLUG = 'openstax'
const REVIEWING_ORG_NAME = 'OpenStax Reviewers'
const DECISION_DATE = new Date('2026-04-02T10:00:00Z')

type DecisionStatus = 'CODE-APPROVED' | 'CODE-CHANGES-REQUESTED' | 'CODE-REJECTED'

const buildEntry = (overrides: Partial<CodeReviewFeedbackEntry> = {}): CodeReviewFeedbackEntry =>
    ({
        id: overrides.id ?? 'code-entry-1',
        authorId: overrides.authorId ?? 'author-1',
        authorName: overrides.authorName ?? 'Reviewer One',
        entryType: overrides.entryType ?? 'REVIEWER-FEEDBACK',
        decision: overrides.decision === undefined ? 'APPROVE' : overrides.decision,
        body: overrides.body ?? JSON.parse(lexicalJson('Reviewer comments go here.')),
        criteria: overrides.criteria ?? null,
        createdAt: overrides.createdAt ?? DECISION_DATE,
    }) as CodeReviewFeedbackEntry

async function setupDecidedStudy(decisionStatus: DecisionStatus, title = 'Effect of Reading Comprehension Tools') {
    const { org, user } = await mockSessionWithTestData({ orgSlug: ORG_SLUG, orgType: 'lab' })
    const { study: dbStudy, job } = await insertTestStudyJobData({
        org,
        researcherId: user.id,
        studyStatus: decisionStatus === 'CODE-APPROVED' ? 'APPROVED' : 'PENDING-REVIEW',
        jobStatus: 'CODE-SUBMITTED',
        title,
    })
    // The header dates the decision from this status-change row, not the feedback entry.
    await insertTestJobStatus(job.id, decisionStatus, { at: DECISION_DATE, userId: user.id })

    await db
        .insertInto('studyJobFile')
        .values({
            studyJobId: job.id,
            name: 'main.R',
            path: `${org.slug}/${dbStudy.id}/${job.id}/main.R`,
            fileType: 'MAIN-CODE',
        })
        .execute()

    const study = actionResult(await getStudyAction({ studyId: dbStudy.id }))
    if (!isSubmittedStudy(study)) throw new Error('test fixture must be a submitted study')
    const latestJob = (await latestJobForStudy(dbStudy.id)) as LatestJobForStudy
    ;(useParams as Mock).mockReturnValue({ orgSlug: ORG_SLUG, studyId: study.id })
    memoryRouter.setCurrentUrl('/')
    return { org, study, job: latestJob, latestJobStatus: decisionStatus }
}

function renderView(
    study: Submitted<SelectedStudy>,
    job: LatestJobForStudy,
    entries: CodeReviewFeedbackEntry[],
    latestJobStatus: DecisionStatus,
    overrides: {
        reviewingOrgName?: string
        feedbackLoadError?: boolean
        nav?: StepNav
    } = {},
) {
    renderWithProviders(
        <CodePostDecisionView
            study={study}
            job={job}
            activityByName={{}}
            entries={entries}
            reviewingOrgName={overrides.reviewingOrgName ?? REVIEWING_ORG_NAME}
            latestJobStatus={latestJobStatus}
            nav={overrides.nav ?? NAV}
            feedbackLoadError={overrides.feedbackLoadError}
        />,
    )
}

describe('CodePostDecisionView', () => {
    describe('header', () => {
        it('reuses the shared section header with STEP 3 / Submit code and no study title as body text', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-APPROVED')
            renderView(study, job, [buildEntry({ decision: 'APPROVE' })], latestJobStatus)

            const header = screen.getByTestId('proposal-section-header')
            expect(within(header).getByText('Step 3')).toBeInTheDocument()
            expect(within(header).getByRole('heading', { level: 2, name: 'Submit code' })).toBeInTheDocument()

            const title = study.title ?? ''
            expect(title).not.toBe('')
            expect(
                screen.getByRole('heading', { level: 1, name: `${title} — Step 3: Submit code` }),
            ).toBeInTheDocument()
            expect(within(header).queryByText(/^Title:/)).not.toBeInTheDocument()
            expect(header).not.toHaveTextContent(title)
        })

        it('dates the approved banner title from the decision row', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-APPROVED')
            renderView(study, job, [buildEntry({ decision: 'APPROVE', createdAt: DECISION_DATE })], latestJobStatus)

            expect(screen.getByTestId('status-alert')).toHaveTextContent(
                `Code approved ${STATUS_ALERT_SEPARATOR} Apr 02, 2026`,
            )
        })

        it('dates the revision-requested banner title from the decision row', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-CHANGES-REQUESTED')
            renderView(
                study,
                job,
                [buildEntry({ decision: 'NEEDS-CLARIFICATION', createdAt: DECISION_DATE })],
                latestJobStatus,
            )

            expect(screen.getByTestId('status-alert')).toHaveTextContent(
                `Revision requested on your code ${STATUS_ALERT_SEPARATOR} Apr 02, 2026`,
            )
        })

        it('dates the declined banner title from the decision row', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-REJECTED')
            renderView(study, job, [buildEntry({ decision: 'REJECT', createdAt: DECISION_DATE })], latestJobStatus)

            expect(screen.getByTestId('status-alert')).toHaveTextContent(
                `Code declined ${STATUS_ALERT_SEPARATOR} Apr 02, 2026`,
            )
        })
    })

    describe('decision banner', () => {
        it('renders the success banner with the reviewing org name for CODE-APPROVED', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-APPROVED')
            renderView(study, job, [buildEntry({ decision: 'APPROVE' })], latestJobStatus)

            const banner = screen.getByTestId('status-alert')
            expect(banner).toHaveAttribute('data-variant', 'success')
            expect(banner).toHaveTextContent(REVIEWING_ORG_NAME)
            expect(banner).toHaveTextContent('Code approved')
            expect(banner).toHaveTextContent(
                'has reviewed and approved your code to run in their secure enclave. An email notification will be sent when outputs become available.',
            )
            expect(screen.getAllByTestId('status-alert')).toHaveLength(1)
        })

        it('renders the action banner for CODE-CHANGES-REQUESTED', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-CHANGES-REQUESTED')
            renderView(study, job, [buildEntry({ decision: 'NEEDS-CLARIFICATION' })], latestJobStatus)

            const banner = screen.getByTestId('status-alert')
            expect(banner).toHaveAttribute('data-variant', 'action')
            expect(banner).toHaveTextContent('Revision requested on your code')
            expect(banner).toHaveTextContent(/requested changes or more information/)
        })

        it('renders the decline banner keeping the terminal copy for CODE-REJECTED', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-REJECTED')
            renderView(study, job, [buildEntry({ decision: 'REJECT' })], latestJobStatus)

            const banner = screen.getByTestId('status-alert')
            expect(banner).toHaveAttribute('data-variant', 'decline')
            expect(banner).toHaveTextContent('Code declined')
            expect(banner).toHaveTextContent(/No further code submissions will be accepted for this study/)
            expect(banner).toHaveTextContent(/If you believe this decision was made in error, contact SafeInsights\./)
        })
    })

    describe('code files section', () => {
        it('renders a standalone Code files section with the submitted code table', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-APPROVED')
            renderView(study, job, [buildEntry({ decision: 'APPROVE' })], latestJobStatus)

            const section = screen.getByTestId('submitted-code-files-section')
            expect(within(section).getByRole('heading', { name: 'Code files' })).toBeInTheDocument()
            expect(within(section).getByTestId('submitted-code-table')).toBeInTheDocument()
        })

        it('hides the "View all" toggle when only one code file exists', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-APPROVED')
            renderView(study, job, [buildEntry({ decision: 'APPROVE' })], latestJobStatus)

            const section = screen.getByTestId('submitted-code-files-section')
            expect(within(section).getByText('main.R')).toBeInTheDocument()
            expect(within(section).queryByTestId('view-all-code-files-toggle')).not.toBeInTheDocument()
        })

        it.each([
            ['CODE-CHANGES-REQUESTED', 'NEEDS-CLARIFICATION'],
            ['CODE-APPROVED', 'APPROVE'],
        ] as const)('shows "View submitted files" below the first file for %s', async (status, decision) => {
            const { org, study, job } = await setupDecidedStudy(status)
            await db
                .insertInto('studyJobFile')
                .values({
                    studyJobId: job.id,
                    name: 'helper.R',
                    path: `${org.slug}/${study.id}/${job.id}/helper.R`,
                    fileType: 'SUPPLEMENTAL-CODE',
                })
                .execute()
            const jobWithTwoFiles = (await latestJobForStudy(study.id)) as LatestJobForStudy
            renderView(study, jobWithTwoFiles, [buildEntry({ decision })], status)

            const section = screen.getByTestId('submitted-code-files-section')
            expect(within(section).queryByText('helper.R')).not.toBeInTheDocument()
            expect(within(section).getByTestId('view-all-code-files-toggle')).toHaveTextContent('View submitted files')
        })
    })

    describe('feedback and notes', () => {
        it('expands the latest entry and collapses prior entries', async () => {
            const scrollHeightSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000)
            try {
                const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-CHANGES-REQUESTED')
                const latest = buildEntry({
                    id: 'latest-entry',
                    decision: 'NEEDS-CLARIFICATION',
                    createdAt: new Date('2026-04-20T10:00:00Z'),
                })
                const prior = buildEntry({
                    id: 'prior-entry',
                    entryType: 'REVIEWER-FEEDBACK',
                    decision: 'APPROVE',
                    createdAt: new Date('2026-04-10T10:00:00Z'),
                })

                renderView(study, job, [latest, prior], latestJobStatus)

                expect(screen.getByTestId('feedback-toggle-latest-entry')).toHaveAttribute('aria-expanded', 'true')
                expect(screen.getByTestId('feedback-toggle-prior-entry')).toHaveAttribute('aria-expanded', 'false')
            } finally {
                scrollHeightSpy.mockRestore()
            }
        })
    })

    describe('navigation', () => {
        it('renders the step nav it is handed, and nothing of its own', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-APPROVED')
            renderView(study, job, [buildEntry({ decision: 'APPROVE' })], latestJobStatus)

            expect(screen.getByTestId('cta-previous-step')).toHaveAttribute('href', '/prev')
            expect(screen.getByTestId('cta-back-to-my-studies')).toHaveAttribute('href', '/dashboard')
        })

        it('renders no step nav at all when the nav is empty', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-APPROVED')
            renderView(study, job, [buildEntry({ decision: 'APPROVE' })], latestJobStatus, { nav: {} })

            expect(screen.queryByTestId('step-navigation')).not.toBeInTheDocument()
        })
    })

    describe('empty feedback', () => {
        it('renders without crashing and shows the decision timestamp from the status-change row', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-APPROVED')
            renderView(study, job, [], latestJobStatus)

            expect(screen.getByTestId('status-alert')).toHaveTextContent(
                `Code approved ${STATUS_ALERT_SEPARATOR} Apr 02, 2026`,
            )
            expect(screen.queryByTestId('feedback-and-notes-section')).not.toBeInTheDocument()
            expect(screen.queryByText('Feedback could not be loaded')).not.toBeInTheDocument()
        })
    })

    describe('feedback load error', () => {
        it('renders the inline notice in place of the feedback section', async () => {
            const { study, job, latestJobStatus } = await setupDecidedStudy('CODE-CHANGES-REQUESTED')
            renderView(study, job, [], latestJobStatus, { feedbackLoadError: true })

            expect(screen.getByText('Feedback could not be loaded')).toBeInTheDocument()
            expect(screen.getByText('Please refresh and try again')).toBeInTheDocument()
            expect(screen.queryByTestId('feedback-and-notes-section')).not.toBeInTheDocument()
        })
    })
})
