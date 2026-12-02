import { Routes } from '@/lib/routes/definitions'
import { expect, test, visitAsRole, withRole } from './e2e.helpers'
import { LAB_SLUG } from './e2e.seed'
import * as study from './study.helpers'

const LOCK_HELPER = 'Launching locks the IDE to you for this study.'

test('a draft explores example data, then keeps its IDE through review and on to Submit code', async ({
    browser,
    studyFeatures,
}) => {
    const studyTitle = studyFeatures.uniqueTitle('explore-example-data')

    await withRole(browser, 'researcher', async (page) => {
        await study.navigateToProposeStudy(page, studyTitle)

        await page.getByRole('tab', { name: 'Explore example data' }).click()
        const files = page.getByTestId('your-files-section')
        await expect(files.getByRole('heading', { name: 'Files' })).toBeVisible()
        await expect(files.getByText(LOCK_HELPER)).toBeVisible()
        // The tab has no button bar: what it builds carries over to Submit code instead.
        await expect(page.getByRole('button', { name: 'Submit proposal' })).toBeHidden()

        const ideTab = page.waitForEvent('popup')
        await files.getByRole('button', { name: /launch ide/i }).click()
        await (await ideTab).close()
        await expect(files.getByText(LOCK_HELPER)).toBeHidden()

        await page.getByRole('tab', { name: 'Study proposal' }).click()
        await study.fillAndSubmitProposal(page)

        // The launch opened a code round, but a proposal under review still opens its status page.
        await visitAsRole(page, study.RESEARCHER_DASHBOARD)
        const row = page.getByRole('row').filter({ hasText: studyTitle })
        await expect(row).toContainText('Proposal submitted')
        await study.clickViewLink(page, row)
        await page.waitForURL(study.onStudyPage(LAB_SLUG, Routes.studySubmitted))
    })

    await withRole(browser, 'reviewer', (page) => study.reviewerApprovesProposal(page, studyTitle))

    await withRole(browser, 'researcher', async (page) => {
        await visitAsRole(page, study.RESEARCHER_DASHBOARD)
        const row = page.getByRole('row').filter({ hasText: studyTitle })
        await expect(row).toContainText('Code draft')
        await study.clickViewLink(page, row)
        await page.waitForURL(study.onStudyPage(LAB_SLUG, Routes.studyCode))

        // Explore's launch already locked the IDE to this researcher, so there is no warning left.
        const files = page.getByTestId('your-files-section')
        await expect(files.getByRole('button', { name: /launch ide/i })).toBeEnabled()
        await expect(files.getByText(LOCK_HELPER)).toBeHidden()
    })
})
