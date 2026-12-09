import { expect, test, withRole } from './e2e.helpers'
import { seedApprovedWithPublishedStudyAgreement } from './e2e.seed'
import { RESEARCHER_DASHBOARD, REVIEWER_DASHBOARD, openStudy } from './flows/dashboard.flows'

// Study-scoped, unlike the global Terms of Service, so this spec publishes its own at runtime against
// a uniquely-titled study and needs no dedicated role.

test('a study with an unacknowledged Study Agreement is blocked until it is acknowledged', async ({
    browser,
    studyFeatures,
}) => {
    const studyTitle = studyFeatures.uniqueTitle('study-agreement-gate')
    await seedApprovedWithPublishedStudyAgreement(studyTitle)

    await withRole(browser, 'researcher', async (page) => {
        await openStudy(page, studyTitle)

        const modal = page.getByRole('dialog').filter({ hasText: 'Study Agreement' })
        await expect(modal).toBeVisible()

        // The agreement is a PDF, so the modal links out rather than rendering it inline.
        await expect(modal.getByRole('link', { name: /Study Agreement/ })).toHaveAttribute('target', '_blank')

        const continueButton = modal.getByRole('button', { name: 'Continue' })
        await expect(continueButton).toBeDisabled()

        // Declining has to lead somewhere: the modal covers the nav.
        await modal.getByRole('button', { name: 'Cancel' }).click()
        await page.waitForURL(RESEARCHER_DASHBOARD)
        // The dashboard has to finish arriving: Firefox aborts a goto issued while this navigation is in flight.
        await expect(page.getByRole('row').filter({ hasText: studyTitle })).toBeVisible()

        // Cancelling settles nothing — re-entering asks again.
        await openStudy(page, studyTitle)
        await expect(modal).toBeVisible()

        await modal.getByRole('checkbox').check()
        await expect(continueButton).toBeEnabled()
        await continueButton.click()

        await expect(modal).toBeHidden()

        // Acknowledged for good: the gate covers every route of the study, so it must not reappear.
        await openStudy(page, studyTitle)
        await expect(page.getByRole('dialog')).toBeHidden()
    })
})

test('the Data Partner is gated by the same agreement, independently of the Research Lab', async ({
    browser,
    studyFeatures,
}) => {
    const studyTitle = studyFeatures.uniqueTitle('study-agreement-gate-dp')
    await seedApprovedWithPublishedStudyAgreement(studyTitle)

    // Acknowledgement is per user, so the lab signing first must not clear the reviewer's gate.
    await withRole(browser, 'researcher', async (page) => {
        await openStudy(page, studyTitle)
        const modal = page.getByRole('dialog').filter({ hasText: 'Study Agreement' })
        await expect(modal).toBeVisible()
        await modal.getByRole('checkbox').check()
        await modal.getByRole('button', { name: 'Continue' }).click()
        await expect(modal).toBeHidden()
    })

    await withRole(browser, 'reviewer', async (page) => {
        await openStudy(page, studyTitle, REVIEWER_DASHBOARD)

        const modal = page.getByRole('dialog').filter({ hasText: 'Study Agreement' })
        await expect(modal).toBeVisible()

        // Cancel returns each party to its own org's dashboard, not the lab's.
        await modal.getByRole('button', { name: 'Cancel' }).click()
        await page.waitForURL(REVIEWER_DASHBOARD)

        await openStudy(page, studyTitle, REVIEWER_DASHBOARD)
        await expect(modal).toBeVisible()

        const continueButton = modal.getByRole('button', { name: 'Continue' })
        await expect(continueButton).toBeDisabled()

        await modal.getByRole('checkbox').check()
        await expect(continueButton).toBeEnabled()
        await continueButton.click()

        await expect(modal).toBeHidden()

        await openStudy(page, studyTitle, REVIEWER_DASHBOARD)
        await expect(page.getByRole('dialog')).toBeHidden()
    })
})
