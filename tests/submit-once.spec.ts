import { expect, test, withRole, fillLexicalField } from './e2e.helpers'
import { LAB_SLUG } from './e2e.seed'
import { Routes } from '@/lib/routes/definitions'
import * as study from './study.helpers'

// OTTER-1012: isPending reaches the confirm button a macrotask after the click, so only the
// hook's own guard stops the second click of a double-click.
test('A double-clicked Submit proposal sends the proposal once', async ({ browser, studyFeatures }) => {
    const studyTitle = studyFeatures.uniqueTitle('submit once')

    await withRole(browser, 'researcher', async (page) => {
        await study.navigateToProposeStudy(page, studyTitle)

        await study.chooseFirstDataset(page)
        await fillLexicalField(page, 'Research question(s)', 'What is the impact of highlighting on student outcomes?')
        await fillLexicalField(page, 'Project summary', 'We analyze archival data to study highlighting behavior.')
        await fillLexicalField(page, 'Impact', 'This research will improve understanding of study habits.')
        await page.getByRole('combobox', { name: 'Principal Investigator' }).click()
        await page.getByRole('option').first().click()

        await page.getByRole('button', { name: 'Submit proposal' }).click()
        const confirmDialog = page.getByRole('dialog')
        await expect(confirmDialog.getByText('Submit your proposal?')).toBeVisible()

        // Only the finalize action sends originTabId with studyInfo; the draft autosave sends studyInfo alone.
        const submitRequests: string[] = []
        page.on('request', (request) => {
            const body = request.postData() ?? ''
            const isServerAction = request.method() === 'POST' && Boolean(request.headers()['next-action'])
            if (isServerAction && body.includes('"studyInfo"') && body.includes('"originTabId"')) {
                submitRequests.push(request.url())
            }
        })

        await confirmDialog.getByRole('button', { name: 'Submit proposal' }).dblclick()

        await page.waitForURL(study.onStudyPage(LAB_SLUG, Routes.studySubmitted))
        await expect(page.getByTestId('status-alert')).toContainText('Proposal submitted to')
        expect(submitRequests).toHaveLength(1)
        await expect(page.getByText('Proposal could not be submitted')).toHaveCount(0)
    })
})
