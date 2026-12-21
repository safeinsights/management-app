import type { Page } from '@playwright/test'
import { Routes } from '@/lib/routes/definitions'
import { createEnclaveClient } from './api/enclave-client'
import { expect, readTestSupportFile, test, visitAsRole, withRole } from './e2e.helpers'
import {
    seedApprovedFusionStudy,
    fusionRunStatuses,
    seedFusionRun,
    seedFusionOrgs,
    seedSubmittedFusionCode,
    submittedMainFilesByOrg,
    type SeededFusionOrgs,
    type SeededOrgRef,
} from './e2e.seed'
import * as flows from './flows'

const MAIN_CODE = 'tests/fixtures/code-samples/analysis.r'
const SOURCE_CODE = 'tests/fixtures/code-samples/code.r'

const orgsOf = (lab: SeededOrgRef, enclave: SeededOrgRef) => ({ labSlug: lab.slug, enclaveSlug: enclave.slug })

async function proposeFusionStudy(page: Page, { lab, destination, source }: SeededFusionOrgs, title: string) {
    await visitAsRole(page, Routes.studyRequest({ orgSlug: lab.slug }))
    await expect(page.getByText('Step 1', { exact: true })).toBeVisible()
    await page.getByLabel(/Study title/).fill(title)

    // Every Data Partner is picked in one list; the first one picked runs the analysis by default.
    await page.getByRole('checkbox', { name: 'Fusion study' }).check()
    await page.getByTestId('fusion-partners-select').click()
    await page.getByRole('option', { name: destination.name }).click()
    await page.getByRole('option', { name: source.name }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('org-select')).toHaveValue(destination.name)

    await page.getByRole('radio', { name: 'R', exact: true }).click()
    await flows.confirmStep1(page)

    await page.waitForURL(flows.onStudyPage(lab.slug, Routes.studyProposal))
    await flows.fillAndSubmitProposal(page)
}

async function approveAsFirstDataPartner(page: Page, { lab, destination, source }: SeededFusionOrgs, title: string) {
    await visitAsRole(page, flows.reviewerDashboard(orgsOf(lab, destination)))
    await flows.viewStudyDetails(page, title)

    const editor = page.getByTestId('review-feedback-section').locator('[contenteditable="true"]')
    await expect(editor).toBeVisible()
    await flows.typeIntoLexical(editor, 'Approving for our side: feasibility and impact look reasonable.')
    await page.getByTestId('review-decision-section').getByRole('radio', { name: 'Approve', exact: true }).check()
    await page.getByRole('button', { name: 'Submit decision' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Approve proposal' }).click()

    const notice = page.getByTestId('fusion-waiting-notice')
    await expect(notice).toContainText(source.name)
    await expect(notice).not.toContainText(destination.name)
}

test('a fusion proposal is approved only once every Data Partner approves it', async ({ browser, studyFeatures }) => {
    const title = studyFeatures.uniqueTitle('fusion-proposal')
    const orgs = await seedFusionOrgs()

    await withRole(browser, 'researcher', (page) => proposeFusionStudy(page, orgs, title))
    await withRole(browser, 'reviewer', async (page) => {
        await approveAsFirstDataPartner(page, orgs, title)
        // The last approval is the one that approves the study, which this flow ends on.
        await flows.reviewerApprovesProposal(page, orgsOf(orgs.lab, orgs.source), title)
    })
})

const resubmitCode = async (page: Page) => {
    await page.getByRole('button', { name: 'Resubmit code for review' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Resubmit code', exact: true }).click()
}

test('only the Data Partner that asked for code changes gets a resubmission', async ({ browser, studyFeatures }) => {
    const title = studyFeatures.uniqueTitle('fusion-resubmit')
    const orgs = await seedFusionOrgs()
    const { studyId } = await seedApprovedFusionStudy(title, orgs)
    await seedSubmittedFusionCode(studyId, orgs)

    await withRole(browser, 'reviewer', async (page) => {
        await visitAsRole(page, Routes.studyReview({ orgSlug: orgs.source.slug, studyId }))
        await flows.reviewerRequestsCodeRevision(page, 'Please aggregate the output before you send it out.')
    })

    await withRole(browser, 'researcher', async (page) => {
        const labStudy = { orgSlug: orgs.lab.slug, studyId }
        await visitAsRole(page, Routes.studyView(labStudy))
        await expect(page.getByTestId('status-alert')).toContainText(orgs.source.name)
        await page.getByTestId('cta-edit-code').click()
        await page.waitForURL(flows.onStudyPage(orgs.lab.slug, Routes.studyResubmit))

        await expect(page.getByText('Please aggregate the output before you send it out.')).toBeVisible()
        await expect(page.getByTestId('your-files-section')).toHaveCount(0)
        const section = page.getByTestId('fusion-source-code-section')
        const chooser = page.waitForEvent('filechooser')
        await section.getByRole('button', { name: 'Upload files' }).click()
        await (await chooser).setFiles(SOURCE_CODE)
        await expect(
            section.getByRole('radio', { name: `Use code.r as the main file for ${orgs.source.name}` }),
        ).toBeChecked()
        await flows.fillLexicalField(page, 'Resubmission note', 'The output is now aggregated.')
        await expect(page.getByText('All changes saved')).toBeVisible()
        await resubmitCode(page)
        await page.waitForURL(Routes.studyView(labStudy))
        // The destination approved long ago, so the study now waits on this Data Partner.
        await expect(page.getByTestId('status-alert')).toContainText(orgs.source.name)
    })

    expect(await submittedMainFilesByOrg(studyId)).toEqual({
        [orgs.destination.slug]: 'analysis.r',
        [orgs.source.slug]: 'code.r',
    })

    await withRole(browser, 'reviewer', async (page) => {
        await visitAsRole(page, Routes.studyReview({ orgSlug: orgs.source.slug, studyId }))
        await expect(page.getByTestId('code-review-section')).toBeVisible()
        await expect(page.getByText('The output is now aggregated.')).toBeVisible()
    })
})

test('a failed run is started again without another code review', async ({ browser, studyFeatures }) => {
    const title = studyFeatures.uniqueTitle('fusion-run-again')
    const orgs = await seedFusionOrgs()
    const { studyId } = await seedApprovedFusionStudy(title, orgs)
    await seedFusionRun(studyId, orgs, 'FAILED')

    await withRole(browser, 'reviewer', async (page) => {
        await visitAsRole(page, Routes.studyReview({ orgSlug: orgs.destination.slug, studyId }))
        await expect(page.getByTestId('status-alert').filter({ hasText: 'Code errored' })).toBeVisible()
        await page.getByRole('button', { name: 'Run again' }).click()
        await page.getByRole('dialog').getByRole('button', { name: 'Run again' }).click()

        await expect(page.getByTestId('run-fusion-again-section')).toHaveCount(0)
        await expect(page.getByTestId('status-alert').filter({ hasText: 'Code errored' })).toHaveCount(0)
    })

    expect(await fusionRunStatuses(studyId)).toEqual(['FAILED', 'READY'])
})

test('the outputs are shared once the destination and then the source approve', async ({
    browser,
    request,
    studyFeatures,
}) => {
    const title = studyFeatures.uniqueTitle('fusion-outputs')
    const privateKey = await readTestSupportFile('private_key.pem')
    const orgs = await seedFusionOrgs()
    const { lab, destination, source } = orgs
    const { studyId } = await seedApprovedFusionStudy(title, orgs)
    const { destinationJobId } = await seedFusionRun(studyId, orgs, 'RUNNING')
    const upload = await createEnclaveClient(request, { orgSlug: destination.slug }).uploadResults(destinationJobId, {
        resultFile: 'tests/assets/safe-results.csv',
    })
    expect(upload.status(), await upload.text()).toBe(200)

    await withRole(browser, 'reviewer', async (page) => {
        const banner = page.getByTestId('status-alert')
        await visitAsRole(page, Routes.studyReview({ orgSlug: source.slug, studyId }))
        await expect(banner.filter({ hasText: `${destination.name} reviews the outputs first` })).toBeVisible()
        await expect(page.getByRole('textbox', { name: 'Security key', exact: true })).toHaveCount(0)

        await flows.reviewerDecryptsAvailableOutputs(page, orgsOf(lab, destination), title, privateKey)
        await flows.reviewerSharesOutputs(page, 'Nothing here identifies our students.')
        await expect(banner.filter({ hasText: `Waiting for ${source.name}` })).toBeVisible()

        await flows.reviewerDecryptsAvailableOutputs(page, orgsOf(lab, source), title, privateKey)
        await flows.reviewerSharesOutputs(page, 'Nothing here identifies our schools.')
        await expect(banner.filter({ hasText: 'Outputs and feedback shared' })).toBeVisible()
    })

    await withRole(browser, 'researcher', async (page) => {
        await visitAsRole(page, Routes.studyView({ orgSlug: lab.slug, studyId }))
        await expect(page.getByRole('heading', { level: 2, name: 'Verify outputs' })).toBeVisible()
        await expect(page.getByRole('textbox', { name: 'Security key', exact: true })).toBeVisible()
        for (const feedback of ['identifies our students', 'identifies our schools']) {
            await expect(page.getByText(feedback)).toBeVisible()
        }
    })
})

test('the code of a fusion study is submitted for every Data Partner at once', async ({ browser, studyFeatures }) => {
    const title = studyFeatures.uniqueTitle('fusion-code')
    const orgs = await seedFusionOrgs()
    const { studyId } = await seedApprovedFusionStudy(title, orgs)

    await withRole(browser, 'researcher', async (page) => {
        await visitAsRole(page, Routes.studyCode({ orgSlug: orgs.lab.slug, studyId }))
        const ownFiles = page.getByTestId('your-files-section')
        await ownFiles.getByLabel('Upload code files').setInputFiles(MAIN_CODE)
        await expect(ownFiles.getByRole('button', { name: 'View analysis.r', exact: true })).toBeVisible()
        await expect(ownFiles.getByRole('radio', { name: 'analysis.r is the main file', exact: true })).toBeVisible()

        // Refused by name until the other Data Partner has code too.
        await expect(page.getByText('All changes saved')).toBeVisible()
        await page.getByRole('button', { name: 'Submit code for review' }).click()
        await expect(page.getByText(`Add the code that will run at ${orgs.source.name}`)).toBeVisible()

        const section = page.getByTestId('fusion-source-code-section')
        await expect(section.getByRole('tab', { name: orgs.source.name })).toBeVisible()
        const chooser = page.waitForEvent('filechooser')
        await section.getByRole('button', { name: 'Upload files' }).click()
        await (await chooser).setFiles(SOURCE_CODE)
        await expect(
            section.getByRole('radio', { name: `Use code.r as the main file for ${orgs.source.name}` }),
        ).toBeChecked()

        await flows.submitCodeForReview(page)
    })

    expect(await submittedMainFilesByOrg(studyId)).toEqual({
        [orgs.destination.slug]: 'analysis.r',
        [orgs.source.slug]: 'code.r',
    })
})
