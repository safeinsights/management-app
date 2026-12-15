import { expect, test, visitAsRole, withRole } from './e2e.helpers'
import * as study from './study.helpers'

// The e2e stack has no MicroVM, so a launch here is refused before it opens a round job. That a
// launch from Explore leaves a draft round through review is covered by
// finalizeStudySubmissionAction's unit test.
test('a draft explores example data, and a launch without the IDE stack opens no code round', async ({
    browser,
    studyFeatures,
}) => {
    const studyTitle = studyFeatures.uniqueTitle('explore-example-data')

    await withRole(browser, 'researcher', async (page) => {
        await study.navigateToProposeStudy(page, studyTitle)

        await page.getByRole('tab', { name: 'Explore example data' }).click()
        const files = page.getByTestId('your-files-section')
        await expect(files.getByRole('heading', { name: 'Files' })).toBeVisible()
        // The tab has no button bar: what it builds carries over to Submit code instead.
        await expect(page.getByRole('button', { name: 'Submit proposal' })).toBeHidden()

        const ideTab = page.waitForEvent('popup')
        await files.getByRole('button', { name: /launch ide/i }).click()
        const ide = await ideTab
        await expect(ide.getByRole('heading', { name: 'The IDE could not start' })).toBeVisible()
        await expect(ide.getByText(/only in deployed environments/)).toBeVisible()
        await ide.close()

        await page.getByRole('tab', { name: 'Study proposal' }).click()
        await study.fillAndSubmitProposal(page)

        await visitAsRole(page, study.RESEARCHER_DASHBOARD)
        const row = page.getByRole('row').filter({ hasText: studyTitle })
        await expect(row).toContainText('Proposal submitted')
    })

    await withRole(browser, 'reviewer', (page) => study.reviewerApprovesProposal(page, studyTitle))

    await withRole(browser, 'researcher', async (page) => {
        await visitAsRole(page, study.RESEARCHER_DASHBOARD)
        const row = page.getByRole('row').filter({ hasText: studyTitle })
        await expect(row).toContainText('Proposal approved')
    })
})
