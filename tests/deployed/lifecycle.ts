import { Routes } from '@/lib/routes/definitions'
import { expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import type { StudyOrgs } from '../flows/page'
import { AI_REVIEW_TIMEOUT, CODEBUILD_SCAN_TIMEOUT, ENCLAVE_RUN_TIMEOUT, POLL_INTERVAL } from './config'

// The stages of a study's life that only a real environment has: the scanner and the AI review
// running in CodeBuild and the job worker, the containerizer, and the enclave itself. Ported from
// qa-review's study-happy-path suite, on the app's own selectors.

export const DEPLOYED_FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'deployed')
export const CODE_SAMPLES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'code-samples')

export const labSlug = () => process.env.E2E_LAB_SLUG ?? 'openstax-lab'
export const enclaveSlug = () => process.env.E2E_ENCLAVE_SLUG ?? 'openstax'
export const orgs = (): StudyOrgs => ({ labSlug: labSlug(), enclaveSlug: enclaveSlug() })
export const dataPartnerName = () => new RegExp(process.env.E2E_DATA_PARTNER_NAME ?? 'openstax', 'i')

// A published Study Agreement gates every route of the study for each party; a Test Lab's studies
// skip it. Either way, continue.
export async function acknowledgeStudyAgreementIfShown(page: Page) {
    const modal = page.getByRole('dialog').filter({ hasText: 'Study Agreement' })
    if (!(await modal.isVisible())) return
    await modal.getByRole('checkbox').check()
    await modal.getByRole('button', { name: 'Continue' }).click()
    await expect(modal).toBeHidden()
}

export async function openCodePage(page: Page, studyId: string) {
    await page.goto(Routes.studyCode({ orgSlug: labSlug(), studyId }), { waitUntil: 'domcontentloaded' })
    await acknowledgeStudyAgreementIfShown(page)
    await expect(page.getByRole('heading', { name: 'Submit code', level: 2 })).toBeVisible()
}

// A path, or a payload uploaded under a name of its own (so no filename can imply the entry point).
export type UploadFile = string | { name: string; mimeType: string; buffer: Buffer }

// The file input takes paths or payloads, not a mix, so a path is read into a payload under its own name.
export const asPayloads = (files: UploadFile[]) =>
    files.map((file) =>
        typeof file === 'string'
            ? { name: path.basename(file), mimeType: 'text/plain', buffer: fs.readFileSync(file) }
            : file,
    )

export async function openReview(page: Page, studyId: string) {
    await page.goto(Routes.studyReview({ orgSlug: enclaveSlug(), studyId }), { waitUntil: 'domcontentloaded' })
    await acknowledgeStudyAgreementIfShown(page)
}

export const scanStatus = (page: Page) => page.getByTestId('security-scan-results').getByRole('status')

// The scan panel's verdict pills (security-scan-panel.tsx).
export const SCAN_PASSED = /^Passed$/
export const SCAN_FLAGGED = /^Needs review$/
export const SCAN_ANY_VERDICT = /^(Passed|Needs review)$/

// The containerizer has finished once the job is JOB-READY, which the pill shows as "Code queued".
// The later pills count too, since the enclave can pick the job up between two dashboard reads.
// "Preparing code" (JOB-PACKAGING) does not: packaging may still never finish.
export const CODE_READY_PILL = /Code queued|Code running|Awaiting outputs|Outputs need review/

// The scanner reports through CodeBuild and the panel polls for it; the pending state going away
// is the signal, within the scan's own budget.
export async function waitForScanVerdict(page: Page, studyId: string, verdict: RegExp) {
    await openReview(page, studyId)
    await expect(scanStatus(page)).not.toContainText(/security scan pending/i, { timeout: CODEBUILD_SCAN_TIMEOUT })
    await expect(scanStatus(page)).toContainText(verdict)
}

export async function expandScanDetails(page: Page): Promise<Locator> {
    const toggle = page.getByTestId('scan-details-toggle')
    await expect(toggle).toBeVisible()
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
        await toggle.click()
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    }
    return page.getByTestId('scan-details-body')
}

// The review job runs in the job worker (SQS on Dev and Staging, in-process on a PR preview) and
// the panel polls for its report.
export async function waitForAiSummary(page: Page, studyId: string) {
    await openReview(page, studyId)
    const body = page.getByTestId('ai-summary-body')
    await expect(body).toBeVisible({ timeout: AI_REVIEW_TIMEOUT })
    await expect(body).not.toContainText(/did not run|CLAUDE_API_KEY/)
    await expect(page.getByTestId('ai-summary-error')).toHaveCount(0)
}

// The pill on the Data Partner's dashboard for `title`, re-read every POLL_INTERVAL until it says
// `pill`; the dashboard does not poll a decided study on its own.
export async function waitForReviewerPill(page: Page, title: string, pill: string | RegExp, timeout: number) {
    await expect(async () => {
        await page.goto(Routes.orgDashboard({ orgSlug: enclaveSlug() }), { waitUntil: 'domcontentloaded' })
        await expect(page.getByRole('row').filter({ hasText: title })).toContainText(pill)
    }).toPass({ timeout, intervals: [POLL_INTERVAL] })
}

// The real enclave polls /api/studies/ready, runs the job and posts the encrypted outputs. The
// review page re-resolves to the outputs step when they arrive, or to the errored one.
export async function waitForEnclaveOutputs(page: Page, studyId: string) {
    await expect(async () => {
        await openReview(page, studyId)
        const errored = page.getByText(/The code errored/i)
        const keyBox = page.getByRole('textbox', { name: 'Security key', exact: true })
        await Promise.race([keyBox.waitFor(), errored.waitFor()]).catch(() => {})
        expect(await errored.isVisible(), `the enclave run of study ${studyId} errored`).toBe(false)
        await expect(keyBox).toBeVisible()
    }).toPass({ timeout: ENCLAVE_RUN_TIMEOUT, intervals: [POLL_INTERVAL] })
}

export async function downloadOutput(page: Page, fileName: string) {
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: `Download ${fileName}`, exact: true }).click()
    const file = await download
    expect(file.suggestedFilename()).toBe(fileName)
    const saved = await file.path()
    expect(saved, `download of ${fileName}: ${await file.failure()}`).toBeTruthy()
}
