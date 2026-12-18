import { Routes } from '@/lib/routes/definitions'
import { authFileFor, expect, goto, reload, test, TestingUsers, withRole, type Page } from './e2e.helpers'
import {
    ENCLAVE_SLUG,
    resolveUserId,
    seedProposalPendingReview,
    seedSavedResearcherProfile,
    withSharedStateLock,
} from './e2e.seed'

// The researcher's professional profile, written by its owner and read by a reviewer from a study.

test.use({ storageState: authFileFor('researcher') })

// The profile belongs to the fixture user every worker shares, so the tests that write it take turns.
test('Researcher edits and saves their professional profile', async ({ page }) => {
    await withSharedStateLock('researcher-profile', () => editProfile(page))
})

async function editProfile(page: Page) {
    const stamp = Date.now().toString(36)
    await seedSavedResearcherProfile('researcher')
    await goto(page, Routes.researcherProfile)
    await expect(page.getByRole('heading', { name: 'Researcher profile', level: 1 })).toBeVisible()
    await expect(page.getByText(TestingUsers.researcher.identifier, { exact: true })).toBeVisible()
    await expect(page.getByText('Last updated January 15, 2025')).toBeVisible()

    await page.getByRole('button', { name: 'Edit profile' }).click()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Edit profile' }).click()

    await page.getByRole('button', { name: 'Add another current affiliation' }).click()
    const affiliation = page.getByRole('group', { name: 'Add current affiliation' })
    await affiliation.getByRole('textbox', { name: 'Institution / Organization' }).fill(`OpenStax ${stamp}`)
    await affiliation.getByRole('textbox', { name: 'Position / Role' }).fill('Research scientist')
    await affiliation.getByRole('button', { name: 'Add', exact: true }).click()

    await page.getByRole('button', { name: 'Add another link' }).click()
    const researchWork = page.getByRole('group', { name: 'Add research work' })
    await researchWork.getByRole('textbox', { name: 'Description' }).fill(`Conference poster ${stamp}`)
    await researchWork.getByRole('textbox', { name: 'Link' }).fill(`https://example.com/poster/${stamp}`)
    await researchWork.getByRole('button', { name: 'Add', exact: true }).click()

    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Profile saved', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Edit profile' })).toBeVisible()
    await expect(page.getByText('Last updated January 15, 2025')).toHaveCount(0)

    await reload(page)
    await expect(page.getByRole('row').filter({ hasText: `OpenStax ${stamp}` })).toBeVisible()
    await expect(page.getByRole('link', { name: `https://example.com/poster/${stamp}` })).toBeVisible()
}

test('Reviewer reads the researcher profile from the study', async ({ browser, studyFeatures }) => {
    const { studyId } = await seedProposalPendingReview(studyFeatures.uniqueTitle('profile-view'))
    const researcherId = await resolveUserId('researcher')

    await withRole(browser, 'reviewer', async (reviewer) => {
        await goto(reviewer, Routes.studyReview({ orgSlug: ENCLAVE_SLUG, studyId }))
        const link = reviewer.getByRole('link', { name: 'Professional profile' }).first()
        await expect(link).toHaveAttribute(
            'href',
            Routes.researcherProfileView({ orgSlug: ENCLAVE_SLUG, studyId, userId: researcherId }),
        )
        await expect(link).toHaveAttribute('target', '_blank')

        await goto(reviewer, Routes.researcherProfileView({ orgSlug: ENCLAVE_SLUG, studyId, userId: researcherId }))
        await expect(reviewer.getByRole('heading', { name: 'Researcher Profile', level: 2 })).toBeVisible()
        await expect(reviewer.getByRole('link', { name: 'Back to study proposal' })).toBeVisible()
        await expect(reviewer.getByText('First name')).toBeVisible()
        await expect(reviewer.getByRole('button', { name: 'Edit' })).toHaveCount(0)
    })
})
