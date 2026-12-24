import { describe, expect, it, type Mock } from 'vitest'
import { useParams } from 'next/navigation'
import dayjs from 'dayjs'
import {
    actionResult,
    db,
    fireEvent,
    insertTestJobStatus,
    insertTestJobStatuses,
    insertTestLaterJob,
    insertTestStudyJobData,
    mockSessionWithTestData,
    readTestSupportFile,
    renderWithProviders,
    type PriorCodeRunOptions,
    requireRawState,
    screen,
    type ScreenInputs,
    waitFor,
    within,
} from '@/tests/unit.helpers'
import type { StudyJobStatus } from '@/database/types'
import { NO_ERROR_LOG_TEXT } from '@/lib/job-error-details'
import { seedEncryptedArtifact, seedJobFileRow } from '@/tests/artifact.helpers'
import { insertTestFusionStudy } from '@/tests/fusion.helpers'
import { getStudyAction } from '@/server/actions/study.actions'
import { latestJobForStudy } from '@/server/db/queries'
import { ReviewerOutputsAvailableScreen } from './reviewer-outputs-available-screen'
import { screenNavProps } from './render-screen'
import { ReviewerOutputsErroredScreen } from './reviewer-outputs-errored-screen'

const setupErrored = async (jobStatus: StudyJobStatus = 'JOB-ERRORED', priorRuns: PriorCodeRunOptions[] = []) => {
    const { org, user } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
    const { study: dbStudy } = await insertTestStudyJobData({ org, researcherId: user.id, jobStatus, priorRuns })
    const study = actionResult(await getStudyAction({ studyId: dbStudy.id }))
    const job = await latestJobForStudy(dbStudy.id)
    const raw = await requireRawState(dbStudy.id)
    ;(useParams as Mock).mockReturnValue({ orgSlug: org.slug, studyId: study.id })
    return { org, user, study, job, raw }
}

const renderScreen = async ({ study, raw }: ScreenInputs, orgSlug: string) =>
    renderWithProviders(
        await ReviewerOutputsErroredScreen({
            study,
            raw,
            orgSlug,
            ...screenNavProps('reviewer', 'reviewer-outputs-errored', raw, {
                orgSlug,
                studyId: study.id,
            }),
        }),
    )

// Scoped to its own render: a timed-out test keeps running and must not drive the next test's screen.
const unlock = async (root: HTMLElement) => {
    const privateKey = await readTestSupportFile('private_key.pem')
    fireEvent.change(within(root).getByRole('textbox'), { target: { value: privateKey } })
    fireEvent.click(within(root).getByRole('button', { name: 'View files' }))
}

const setupWithArtifact = async (priorRuns: PriorCodeRunOptions[] = []) => {
    const ctx = await setupErrored('JOB-ERRORED', priorRuns)
    await seedEncryptedArtifact(ctx.job.id, {
        fileType: 'ENCRYPTED-CODE-RUN-LOG',
        files: [{ name: 'run.log', content: 'boom' }],
    })
    return { ...ctx, job: await latestJobForStudy(ctx.study.id) }
}

describe('ReviewerOutputsErroredScreen before decryption', () => {
    it('renders the shared page and section headers', async () => {
        const { org, study, raw } = await setupErrored()
        await renderScreen({ study, raw }, org.slug)

        expect(
            screen.getByRole('heading', { level: 1, name: `${study.title} — Step 3: Review outputs` }),
        ).toBeInTheDocument()
        expect(screen.getByTestId('proposal-section-header')).toHaveTextContent('Step 3')
        expect(screen.getByTestId('proposal-section-header')).toHaveTextContent('Review outputs')
    })

    it('asks for the security key rather than showing the review view', async () => {
        const { org, study, raw } = await setupWithArtifact()
        await renderScreen({ study, raw }, org.slug)

        expect(screen.getByRole('heading', { name: /^code run /i })).toBeInTheDocument()
        expect(
            screen.getByText(
                'Output files are encrypted. Enter your security key to access outputs from this and previous code runs.',
            ),
        ).toBeInTheDocument()
        expect(screen.getByTestId('status-alert')).toHaveTextContent('Code errored')
    })

    // OTTER-769: with a readable log the banner is the design's single sentence, and nothing about
    // the stage that failed, which the log itself explains.
    it('asks for the key in one sentence when the log can be decrypted', async () => {
        const { org, study, raw } = await setupWithArtifact()
        await renderScreen({ study, raw }, org.slug)

        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveTextContent('Enter your security key below to access the outputs and see what went wrong.')
        expect(alert).not.toHaveTextContent('The code ran in the secure enclave')
        expect(alert).not.toHaveTextContent(NO_ERROR_LOG_TEXT)
        expect(screen.getByRole('heading', { name: /^code run /i })).toBeInTheDocument()
    })

    it('hides the outputs table, decision section and submit until a key validates', async () => {
        const { org, study, raw } = await setupWithArtifact()
        await renderScreen({ study, raw }, org.slug)

        expect(screen.queryByTestId('code-run-outputs')).toBeNull()
        expect(screen.queryByTestId('outputs-decision-section')).toBeNull()
        expect(screen.queryByTestId('outputs-submit-decision')).toBeNull()
    })

    it('keeps the outputs hidden when the key is wrong', async () => {
        const { org, study, job, raw } = await setupErrored()
        await seedEncryptedArtifact(job.id, {
            fileType: 'ENCRYPTED-CODE-RUN-LOG',
            files: [{ name: 'run.log', content: 'boom' }],
        })
        const { container } = await renderScreen({ study, raw }, org.slug)
        const view = within(container)
        await view.findByRole('button', { name: 'View files' })

        fireEvent.change(view.getByRole('textbox'), { target: { value: 'not-a-real-key' } })
        fireEvent.click(view.getByRole('button', { name: 'View files' }))

        expect(
            await screen.findByText('Invalid key. Check that you copied the full key and enter it again.'),
        ).toBeInTheDocument()
        expect(screen.queryByTestId('code-run-outputs')).toBeNull()
    })

    // OTTER-675: an artifact exists but the fetch returns nothing (no registered public key). A
    // well-formed key must not unlock the review view, nor fall through to the no-artifacts path.
    it('does not unlock the review view when the artifacts cannot be fetched', async () => {
        const { org, user, study, job, raw } = await setupErrored()
        await seedEncryptedArtifact(job.id, {
            fileType: 'ENCRYPTED-CODE-RUN-LOG',
            files: [{ name: 'run.log', content: 'boom' }],
        })
        await db.deleteFrom('userPublicKey').where('userId', '=', user.id).execute()
        const { container } = await renderScreen({ study, raw }, org.slug)
        await screen.findByRole('button', { name: 'View files' })

        await unlock(container)

        expect(await screen.findByText('No encrypted outputs available to decrypt.')).toBeInTheDocument()
        expect(screen.queryByTestId('code-run-outputs')).toBeNull()
        expect(screen.queryByTestId('outputs-decision-section')).toBeNull()
    })

    it('links Previous step to the read-only code page for this study', async () => {
        const { org, study, raw } = await setupWithArtifact()
        await renderScreen({ study, raw }, org.slug)

        expect(screen.getByRole('link', { name: /previous step/i })).toHaveAttribute(
            'href',
            `/${org.slug}/study/${study.id}/review/code`,
        )
    })

    it('reports a missing error status rather than rendering the screen', async () => {
        const { org, study, raw } = await setupErrored('JOB-RUNNING')
        await renderScreen({ study, raw }, org.slug)

        expect(screen.getByText('No error found')).toBeInTheDocument()
    })

    it('shows a not-found alert when the errored run already has a files decision', async () => {
        const { org, study, job } = await setupErrored()
        await insertTestJobStatus(job.id, 'FILES-APPROVED')
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        expect(screen.getByText('No error found')).toBeInTheDocument()
    })
})

// OTTER-524: the banner must match what the job actually holds, and a run with no artifact must
// still let the reviewer record a decision.
describe('ReviewerOutputsErroredScreen with no error log', () => {
    const addStatus = async (jobId: string, status: StudyJobStatus) => {
        await insertTestJobStatus(jobId, status)
    }

    it('offers neither a key form nor sharing when the only artifact is a security scan log', async () => {
        const { org, study, job } = await setupErrored()
        await seedEncryptedArtifact(job.id, {
            fileType: 'ENCRYPTED-SECURITY-SCAN-LOG',
            files: [{ name: 'security-scan-log.txt', content: 'clean' }],
        })
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveTextContent('There is no error log for this run.')
        expect(alert).not.toHaveTextContent('see what went wrong')
        expect(alert).not.toHaveTextContent('security key')
        expect(screen.queryByRole('heading', { name: /security key/i })).toBeNull()
        const [shareOutputs] = screen.getAllByRole('radio')
        expect(shareOutputs).toBeDisabled()
    })

    it('neither denies nor promises a key for a plaintext-only error log', async () => {
        const { org, study, job } = await setupErrored()
        await seedJobFileRow(job.id, 'PACKAGING-ERROR-LOG', 'packaging-error-log.txt')
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveTextContent('An error log was recorded for this run, but it cannot be displayed here.')
        expect(alert).not.toHaveTextContent('security key')
        expect(screen.queryByRole('heading', { name: /security key/i })).toBeNull()
    })

    it('still requires a key for an errored run that produced results', async () => {
        const { org, study, job } = await setupErrored()
        await seedEncryptedArtifact(job.id, {
            fileType: 'ENCRYPTED-RESULT',
            files: [{ name: 'results.csv', content: 'a,b\n1,2' }],
        })
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveTextContent('There is no error log for this run.')
        expect(alert).toHaveTextContent('Enter your security key below')
        expect(screen.getByRole('heading', { name: /^code run /i })).toBeInTheDocument()
        expect(screen.queryByTestId('outputs-decision-section')).toBeNull()
    })

    it('names packaging as the failed stage when the job never reached JOB-READY', async () => {
        const { org, study, job } = await setupErrored()
        await addStatus(job.id, 'JOB-PACKAGING')
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        expect(screen.getByTestId('status-alert')).toHaveTextContent('The code environment image could not be prepared')
    })

    it('says the code ran when the job reached JOB-RUNNING', async () => {
        const { org, study, job } = await setupErrored()
        await addStatus(job.id, 'JOB-RUNNING')
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        expect(screen.getByTestId('status-alert')).toHaveTextContent('The code ran in the secure enclave')
    })

    it('explains a recorded failure class in place of the stage sentence', async () => {
        const { org, study, job } = await setupErrored()
        await insertTestJobStatus(job.id, 'JOB-ERRORED', { message: 'BASE_IMAGE_UNAVAILABLE' })
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveTextContent('could not be found or could not be accessed')
        expect(alert).toHaveTextContent('Code Environments page')
        expect(alert).toHaveTextContent('An organization administrator can check the image URL')
    })

    it('never renders raw service text recorded against the status', async () => {
        const { org, study, job } = await setupErrored()
        await addStatus(job.id, 'JOB-PACKAGING')
        const raw = 'Command "aws s3 sync s3://si-secret-bucket/studies/x/code" exited with code 1'
        await insertTestJobStatus(job.id, 'JOB-ERRORED', { message: raw })
        const rawState = await requireRawState(study.id)
        await renderScreen({ study, raw: rawState }, org.slug)

        const alert = screen.getByTestId('status-alert')
        expect(alert).not.toHaveTextContent('s3://')
        expect(alert).not.toHaveTextContent('si-secret-bucket')
        expect(alert).toHaveTextContent('The code environment image could not be prepared')
    })

    // Several services append their own JOB-ERRORED row, so reading only the newest would erase
    // the classified reason.
    it('surfaces the classified reason even when a later errored row overwrites the order', async () => {
        const { org, study, job } = await setupErrored()
        await addStatus(job.id, 'JOB-PACKAGING')
        await insertTestJobStatus(job.id, 'JOB-ERRORED', { message: 'BASE_IMAGE_UNAVAILABLE' })
        await insertTestJobStatus(job.id, 'JOB-ERRORED', { message: null })
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        expect(screen.getByTestId('status-alert')).toHaveTextContent('could not be found or could not be accessed')
    })

    it('names no stage when the job errored before packaging started', async () => {
        const { org, study, raw } = await setupErrored()
        await renderScreen({ study, raw }, org.slug)

        const alert = screen.getByTestId('status-alert')
        expect(alert).not.toHaveTextContent('The code environment image could not be prepared')
        expect(alert).toHaveTextContent('This run did not complete successfully.')
    })

    it('asks for no key when the run produced nothing to decrypt', async () => {
        const { org, study, raw } = await setupErrored()
        await renderScreen({ study, raw }, org.slug)

        expect(screen.queryByRole('heading', { name: /security key/i })).toBeNull()
        expect(screen.queryByTestId('code-run-outputs')).toBeNull()
        expect(screen.queryByTestId('code-run-card')).toBeNull()
    })

    it('lets the reviewer record a decision without a key', async () => {
        const { org, study, raw } = await setupErrored()
        await renderScreen({ study, raw }, org.slug)

        const decision = screen.getByTestId('outputs-decision-section')
        expect(within(decision).getByTestId('outputs-submit-decision')).toBeEnabled()
    })

    it('offers only share-feedback-only, with sharing disabled and explained', async () => {
        const { org, study, raw } = await setupErrored()
        await renderScreen({ study, raw }, org.slug)

        const [shareOutputs, feedbackOnly] = screen.getAllByRole('radio')
        expect(shareOutputs).toBeDisabled()
        expect(feedbackOnly).toBeEnabled()
        expect(screen.getByTestId('outputs-decision-section')).toHaveTextContent(
            `There is nothing from this run that can be shared with ${study.submittingLabName}.`,
        )
    })

    it('does not deny the files it cannot share when an undecryptable log exists', async () => {
        const { org, study, job } = await setupErrored()
        await seedJobFileRow(job.id, 'PACKAGING-ERROR-LOG', 'packaging-error-log.txt')
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        const section = screen.getByTestId('outputs-decision-section')
        expect(section).not.toHaveTextContent('There are no output files')
        expect(section).toHaveTextContent('There is nothing from this run that can be shared with')
    })

    it('does not deny a legacy plaintext result it cannot offer', async () => {
        const { org, study, job } = await setupErrored()
        await seedJobFileRow(job.id, 'APPROVED-RESULT', 'results.csv')
        const raw = await requireRawState(study.id)
        await renderScreen({ study, raw }, org.slug)

        const section = screen.getByTestId('outputs-decision-section')
        expect(section).not.toHaveTextContent('There are no outputs')
        expect(section).toHaveTextContent('Sharing outputs is not available for this run')
    })

    // Both screens share OutputsReviewPanel, but the no-artifact bypass is opt-in per screen.
    it('does not leak the bypass into the outputs-available screen', async () => {
        const { org, user } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
        const { study: dbStudy } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            jobStatus: 'RUN-COMPLETE',
        })
        const study = actionResult(await getStudyAction({ studyId: dbStudy.id }))
        const raw = await requireRawState(dbStudy.id)
        ;(useParams as Mock).mockReturnValue({ orgSlug: org.slug, studyId: study.id })

        renderWithProviders(
            await ReviewerOutputsAvailableScreen({
                study,
                raw,
                orgSlug: org.slug,
                ...screenNavProps('reviewer', 'reviewer-outputs-available', raw, {
                    orgSlug: org.slug,
                    studyId: study.id,
                }),
            }),
        )

        expect(screen.getByRole('heading', { name: /^code run /i })).toBeInTheDocument()
        expect(screen.queryByTestId('outputs-decision-section')).toBeNull()
    })

    it('keeps the decision unselected on arrival so closing the round stays deliberate', async () => {
        const { org, study, raw } = await setupErrored()
        await renderScreen({ study, raw }, org.slug)

        for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked()
    })
})

describe('ReviewerOutputsErroredScreen after decryption', () => {
    const setupDecrypted = async (files: { name: string; content: string }[]) => {
        const { org, study, job, raw } = await setupErrored()
        await seedEncryptedArtifact(job.id, { fileType: 'ENCRYPTED-CODE-RUN-LOG', files: files })
        const { container } = await renderScreen({ study, raw }, org.slug)
        await within(container).findByRole('button', { name: 'View files' })
        await unlock(container)
        await waitFor(() => expect(latestRunOutputs(container)).toBeInTheDocument())
        return { org, study, job, container }
    }

    it('swaps the key form for the outputs table and decision section', async () => {
        await setupDecrypted([{ name: 'run.log', content: 'boom' }])

        expect(screen.queryByRole('heading', { name: /security key/i })).toBeNull()
        expect(latestRunOutputs()).toBeInTheDocument()
        expect(screen.getByTestId('outputs-decision-section')).toBeInTheDocument()
        expect(screen.getByTestId('outputs-submit-decision')).toBeInTheDocument()
    })

    // OTTER-1062: Code run card with its header, then the Decision card holding Submit decision,
    // then only Previous step.
    it('keeps the Code run header and puts Submit decision in the Decision card', async () => {
        await setupDecrypted([{ name: 'run.log', content: 'boom' }])

        const card = screen.getByTestId('code-run-card')
        expect(within(card).getByRole('heading', { name: /^code run /i })).toBeInTheDocument()
        const decision = screen.getByTestId('outputs-decision-section')
        expect(within(decision).getByTestId('outputs-submit-decision')).toBeInTheDocument()
        const nav = screen.getByTestId('step-navigation')
        expect(within(nav).queryByTestId('outputs-submit-decision')).toBeNull()
        expect(card.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(decision.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('replaces the errored banner with the review-before-sharing warning', async () => {
        const { study } = await setupDecrypted([{ name: 'run.log', content: 'boom' }])
        const labName = study.submittingLabName

        const alert = screen.getByTestId('status-alert')
        expect(alert).toHaveTextContent('Review the outputs before sharing')
        expect(alert).toHaveTextContent(
            `As the reviewer, you are responsible for checking the outputs for sensitive or restricted information* before they are shared with ${labName}.`,
        )
        expect(alert).toHaveTextContent(
            '*Sensitive data could cause harm if disclosed, such as personally identifiable information (PII). Restricted data is limited by a data use agreement or policy.',
        )
        expect(alert).toHaveAttribute('data-variant', 'action')
    })

    it('associates the footnote with the asterisked sentence via aria-describedby', async () => {
        await setupDecrypted([{ name: 'run.log', content: 'boom' }])

        const described = screen
            .getByTestId('status-alert')
            .querySelector('[aria-describedby="outputs-sensitive-data-footnote"]')
        expect(described).not.toBeNull()
        expect(document.getElementById('outputs-sensitive-data-footnote')).toHaveTextContent(
            /Sensitive data could cause harm if disclosed/,
        )
    })

    it('lists every decrypted file with an empty activity state', async () => {
        await setupDecrypted([
            { name: 'run.log', content: 'boom' },
            { name: 'results.csv', content: 'a,b\n1,2' },
        ])

        expect(screen.getByRole('button', { name: 'run.log' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'results.csv' })).toBeInTheDocument()
        await waitFor(() => expect(screen.getAllByText('No activity yet')).toHaveLength(2))
    })

    it('offers Download all once two files are present', async () => {
        await setupDecrypted([
            { name: 'run.log', content: 'boom' },
            { name: 'results.csv', content: 'a,b\n1,2' },
        ])

        expect(screen.getByRole('button', { name: 'Download all' })).toBeInTheDocument()
    })

    it('omits Download all for a single file', async () => {
        await setupDecrypted([{ name: 'run.log', content: 'boom' }])

        expect(screen.queryByRole('button', { name: 'Download all' })).toBeNull()
    })

    it('keeps Submit decision enabled on arrival', async () => {
        await setupDecrypted([{ name: 'run.log', content: 'boom' }])

        expect(screen.getByTestId('outputs-submit-decision')).toBeEnabled()
    })

    it('flags both empty fields and opens no modal on a blank submit', async () => {
        const { study, container } = await setupDecrypted([{ name: 'run.log', content: 'boom' }])
        const labName = study.submittingLabName

        fireEvent.click(within(container).getByTestId('outputs-submit-decision'))

        expect(await screen.findByText(`Enter your feedback for ${labName} before submitting.`)).toBeInTheDocument()
        expect(screen.getByText('Select an option before submitting')).toBeInTheDocument()
        expect(screen.queryByText('Submit your decision?')).toBeNull()
    })

    it('records a view against the file when its name is clicked', async () => {
        const { job, container } = await setupDecrypted([{ name: 'run.log', content: 'boom' }])
        const view = within(container)
        await waitFor(() => expect(view.getByText('No activity yet')).toBeInTheDocument())

        fireEvent.click(view.getByRole('button', { name: 'run.log' }))

        // The cell is refetched when the recording settles, so the row is already there after this.
        await waitFor(() => expect(screen.queryByText('No activity yet')).toBeNull())

        const rows = await db
            .selectFrom('studyJobFileActivity')
            .innerJoin('studyJobFile', 'studyJobFile.id', 'studyJobFileActivity.studyJobFileId')
            .where('studyJobFile.studyJobId', '=', job.id)
            .selectAll('studyJobFileActivity')
            .execute()
        expect(rows).toHaveLength(1)
        expect(rows[0].action).toBe('VIEWED')
        expect(rows[0].filePath).toBe('run.log')
    })
})

describe('ReviewerOutputsErroredScreen code run history', () => {
    it('is absent when the latest run is the only one', async () => {
        const { org, study, raw } = await setupWithArtifact()
        await renderScreen({ study, raw }, org.slug)
        await within(screen.getByTestId('security-key-form')).findByRole('button', { name: 'View files' })

        expect(screen.queryByTestId('code-run-history')).toBeNull()
    })

    it('counts the earlier runs before the outputs are decrypted', async () => {
        const { org, study, raw } = await setupWithArtifact(
            [2, 4, 6].map((days) => ({ ranAt: dayjs().subtract(days, 'day').toDate() })),
        )
        await renderScreen({ study, raw }, org.slug)
        await within(screen.getByTestId('security-key-form')).findByRole('button', { name: 'View files' })

        expect(screen.getByRole('heading', { name: 'Code run history (3)' })).toBeInTheDocument()
        expect(screen.getByTestId('security-key-form')).toBeInTheDocument()
    })
})

// OTTER-882: the code run card shows the latest run alone. An earlier run's files, even one with the
// same name, belong to the code run history.
describe('ReviewerOutputsErroredScreen with an earlier run', () => {
    it("lists only the latest run's files", async () => {
        const { org, user } = await mockSessionWithTestData({ orgSlug: 'openstax', orgType: 'enclave' })
        const { study: dbStudy, job: earlierJob } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            jobStatus: 'JOB-ERRORED',
        })
        await insertTestJobStatuses(earlierJob.id, ['FILES-REJECTED'])
        const latestJob = await insertTestLaterJob(dbStudy.id, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-ERRORED'])
        await seedEncryptedArtifact(earlierJob.id, {
            fileType: 'ENCRYPTED-CODE-RUN-LOG',
            files: [
                { name: 'earlier.log', content: 'earlier' },
                { name: 'run.log', content: 'earlier' },
            ],
        })
        await seedEncryptedArtifact(latestJob.id, {
            fileType: 'ENCRYPTED-CODE-RUN-LOG',
            files: [
                { name: 'latest.log', content: 'latest' },
                { name: 'run.log', content: 'latest' },
            ],
        })
        const study = actionResult(await getStudyAction({ studyId: dbStudy.id }))
        ;(useParams as Mock).mockReturnValue({ orgSlug: org.slug, studyId: study.id })

        const { container } = await renderScreen({ study, raw: await requireRawState(dbStudy.id) }, org.slug)
        await screen.findByRole('button', { name: 'View files' })
        await unlock(container)
        await waitFor(() => expect(latestRunOutputs()).toBeInTheDocument())
        await waitFor(() => expect(screen.getAllByText('No activity yet')).toHaveLength(2))

        expect(screen.getByRole('button', { name: 'latest.log' })).toBeInTheDocument()
        expect(screen.getAllByRole('button', { name: 'run.log' })).toHaveLength(1)
        expect(screen.queryByRole('button', { name: 'earlier.log' })).toBeNull()
    })
})

// History rows render their own outputs section, so look inside the latest run's card.
const latestRunOutputs = (root: HTMLElement = document.body) =>
    within(within(root).getByTestId('code-run-card')).getByTestId('code-run-outputs')

describe('ReviewerOutputsErroredScreen of a fusion study', () => {
    const setupFusion = async (runStatus: 'FAILED' | 'RUNNING') => {
        const fusion = await insertTestFusionStudy({ status: runStatus })
        for (const { jobId } of [fusion.source, fusion.destination]) {
            await insertTestJobStatuses(jobId, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-READY', 'JOB-ERRORED'])
        }
        const orgSlug = fusion.destination.org.slug
        await mockSessionWithTestData({ orgSlug, orgType: 'enclave' })
        ;(useParams as Mock).mockReturnValue({ orgSlug, studyId: fusion.studyId })
        const study = actionResult(await getStudyAction({ studyId: fusion.studyId, orgSlug }))
        await renderScreen({ study, raw: await requireRawState(fusion.studyId) }, orgSlug)
    }

    it('offers to run the code again, and asks first', async () => {
        await setupFusion('FAILED')
        fireEvent.click(screen.getByRole('button', { name: 'Run again' }))
        const dialog = await screen.findByRole('dialog', { name: 'Run the code again?' })
        expect(within(dialog).getByRole('button', { name: 'Run again' })).toBeInTheDocument()
    })

    it('does not offer it while the attempt is still open', async () => {
        await setupFusion('RUNNING')
        expect(screen.queryByTestId('run-fusion-again-section')).not.toBeInTheDocument()
    })

    it('does not offer it for an ordinary study', async () => {
        const { org, study, raw } = await setupErrored()
        await renderScreen({ study, raw }, org.slug)
        expect(screen.queryByTestId('run-fusion-again-section')).not.toBeInTheDocument()
    })
})
