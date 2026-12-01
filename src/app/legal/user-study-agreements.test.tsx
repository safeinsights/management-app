import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import {
    actionResult,
    db,
    faker,
    insertTestOrg,
    insertTestStudyOnly,
    isSortableHeader,
    mockSessionWithTestData,
    renderWithProviders,
    tableHeader,
    testUploadFile,
} from '@/tests/unit.helpers'
import { acknowledgeLegalDocumentAction } from '@/server/actions/legal-acknowledgement.actions'
import {
    createLegalDocumentDraftAction,
    publishLegalDocumentVersionAction,
} from '@/server/actions/legal-document.actions'
import type { OrgType } from '@/database/types'
import { Routes } from '@/lib/routes'
import { UserStudyAgreements } from './user-study-agreements'

vi.mock('@/server/aws', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/server/aws')>()
    return {
        ...actual,
        // Implementations, not mockResolvedValue: mockReset wipes the latter.
        signedUrlForFile: vi.fn(async () => 'https://mock-signed-url.example.com/file'),
        storeS3File: vi.fn(),
    }
})

const seedAcknowledgedAgreement = async (title: string, signedAt: string, readerType: OrgType = 'enclave') => {
    const { org, user, restoreSession } = await mockSessionWithTestData({ orgType: readerType })
    const otherOrg = await insertTestOrg({
        slug: faker.string.alpha(10),
        type: readerType === 'enclave' ? 'lab' : 'enclave',
    })
    const [dataPartner, researchLab] = readerType === 'enclave' ? [org, otherOrg] : [otherOrg, org]
    const { study } = await insertTestStudyOnly({
        org: dataPartner,
        submittedByOrg: researchLab,
        title,
        status: 'APPROVED',
        withStudyAgreement: false,
    })

    await mockSessionWithTestData({ isSiAdmin: true })
    const { version } = actionResult(
        await createLegalDocumentDraftAction({ type: 'SLA', studyId: study.id, file: testUploadFile('agreement.pdf') }),
    )
    actionResult(await publishLegalDocumentVersionAction({ versionId: version.id, signedAt }))

    restoreSession()
    actionResult(await acknowledgeLegalDocumentAction({ versionId: version.id }))

    return { study, dataPartner, researchLab, dataPartnerName: dataPartner.name, user, restoreSession, version }
}

// Postgres now() is the transaction clock, so two acks written back to back can share a timestamp.
const setAckedAt = (versionId: string, ackedAt: Date) =>
    db
        .updateTable('legalDocumentAcknowledgement')
        .set({ ackedAt })
        .where('legalDocumentVersionId', '=', versionId)
        .execute()

const rowFor = async (title: string) => {
    await waitFor(() => expect(screen.getByText(title)).toBeDefined())
    const row = screen.getByText(title).closest('tr')
    if (!row) throw new Error(`no table row for ${title}`)
    return row
}

const rowTitles = () =>
    screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.textContent ?? '')

describe('UserStudyAgreements', () => {
    it('names both parties and links the PDF for an acknowledged agreement', async () => {
        const title = `Signed ${faker.string.alpha(6)}`
        const { study, researchLab, dataPartnerName, version } = await seedAcknowledgedAgreement(title, '2026-06-17')
        await setAckedAt(version.id, new Date('2026-06-20T12:00:00Z'))

        renderWithProviders(<UserStudyAgreements />)

        const row = await rowFor(title)
        expect(within(row).getByText(study.id)).toBeDefined()
        expect(within(row).getByText(researchLab.name)).toBeDefined()
        expect(within(row).getByText(dataPartnerName)).toBeDefined()
        expect(within(row).getByText('Jun 17, 2026')).toBeDefined()
        expect(within(row).getByText('Jun 20, 2026')).toBeDefined()
        expect(within(row).getByRole('link', { name: /PDF/ })).toHaveAttribute('href', `/dl/legal/${version.id}`)
    })

    it('links a Data Partner member to the review page of the study', async () => {
        const title = `Review ${faker.string.alpha(6)}`
        const { study, dataPartner } = await seedAcknowledgedAgreement(title, '2026-06-17')

        renderWithProviders(<UserStudyAgreements />)

        const row = await rowFor(title)
        expect(within(row).getByRole('link', { name: title })).toHaveAttribute(
            'href',
            Routes.studyReview({ orgSlug: dataPartner.slug, studyId: study.id }),
        )
    })

    it('links a Research Lab member to the researcher view of the study', async () => {
        const title = `View ${faker.string.alpha(6)}`
        const { study, researchLab } = await seedAcknowledgedAgreement(title, '2026-06-17', 'lab')

        renderWithProviders(<UserStudyAgreements />)

        const row = await rowFor(title)
        expect(within(row).getByRole('link', { name: title })).toHaveAttribute(
            'href',
            Routes.studyView({ orgSlug: researchLab.slug, studyId: study.id }),
        )
    })

    it('links a member of both orgs to the researcher view of the study', async () => {
        const title = `Both ${faker.string.alpha(6)}`
        const { study, researchLab, user } = await seedAcknowledgedAgreement(title, '2026-06-17')
        await db.insertInto('orgUser').values({ orgId: researchLab.id, userId: user.id, isAdmin: false }).execute()

        renderWithProviders(<UserStudyAgreements />)

        const row = await rowFor(title)
        expect(within(row).getByRole('link', { name: title })).toHaveAttribute(
            'href',
            Routes.studyView({ orgSlug: researchLab.slug, studyId: study.id }),
        )
    })

    it('links the study ID in place of a missing title', async () => {
        const { study, dataPartner } = await seedAcknowledgedAgreement(
            `Untitled ${faker.string.alpha(6)}`,
            '2026-06-17',
        )
        // Only a draft may lack a title; an acknowledged agreement keeps the row listed whatever the status.
        await db.updateTable('study').set({ status: 'DRAFT', title: null }).where('id', '=', study.id).execute()

        renderWithProviders(<UserStudyAgreements />)

        await waitFor(() =>
            expect(screen.getByRole('link', { name: study.id })).toHaveAttribute(
                'href',
                Routes.studyReview({ orgSlug: dataPartner.slug, studyId: study.id }),
            ),
        )
    })

    it('clamps a long title to a bounded cell and shows it in full in a tooltip', async () => {
        const title = `Long ${faker.lorem.words(40)}`
        await seedAcknowledgedAgreement(title, '2026-06-17')

        renderWithProviders(<UserStudyAgreements />)

        const row = await rowFor(title)
        const link = within(row).getByRole('link', { name: title })
        // Ellipsis without a bounded width would let the column grow instead of clamping.
        const cell = link.closest('td')
        expect(cell).toHaveClass('mantine-datatable-ellipsis')
        expect(cell).toHaveStyle({ width: '20%', maxWidth: '0' })

        fireEvent.mouseEnter(link)
        await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent(title))
    })

    it('clamps the study ID to 96px on one line and shows it in full in a tooltip', async () => {
        const title = `Id ${faker.string.alpha(6)}`
        const { study } = await seedAcknowledgedAgreement(title, '2026-06-17')

        renderWithProviders(<UserStudyAgreements />)

        const row = await rowFor(title)
        const text = within(row).getByText(study.id)
        const cell = text.closest('td')
        expect(cell).toHaveClass('mantine-datatable-ellipsis')
        expect(cell).toHaveStyle({ width: '96px', maxWidth: '0' })

        fireEvent.mouseEnter(text)
        await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent(study.id))
    })

    it('shows the clamped Study ID header label in a tooltip', async () => {
        await seedAcknowledgedAgreement(`Header ${faker.string.alpha(6)}`, '2026-06-17')

        renderWithProviders(<UserStudyAgreements />)
        await waitFor(() => expect(rowTitles()).toHaveLength(1))
        expect(tableHeader('Study ID')).toHaveStyle({ width: '96px' })

        fireEvent.mouseEnter(screen.getByText('Study ID'))
        await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent('Study ID'))
    })

    it('clamps long party names to bounded cells and shows them in full in a tooltip', async () => {
        const title = `Parties ${faker.string.alpha(6)}`
        const { researchLab, dataPartner } = await seedAcknowledgedAgreement(title, '2026-06-17')
        const fromName = `Lab ${faker.lorem.words(12)}`
        const toName = `Partner ${faker.lorem.words(12)}`
        await db.updateTable('org').set({ name: fromName }).where('id', '=', researchLab.id).execute()
        await db.updateTable('org').set({ name: toName }).where('id', '=', dataPartner.id).execute()

        renderWithProviders(<UserStudyAgreements />)

        const row = await rowFor(title)
        for (const header of ['From', 'To']) {
            expect(screen.getByRole('columnheader', { name: header })).toHaveStyle({ maxWidth: '0' })
        }
        for (const name of [fromName, toName]) {
            const text = within(row).getByText(name)
            const cell = text.closest('td')
            expect(cell).toHaveClass('mantine-datatable-ellipsis')
            expect(cell).toHaveStyle({ width: '32.5%', maxWidth: '0' })

            fireEvent.mouseEnter(text)
            await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent(name))
            fireEvent.mouseLeave(text)
            await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
        }
    })

    it('shows the title link in plain black rather than link navy', async () => {
        const title = `Plain ${faker.string.alpha(6)}`
        await seedAcknowledgedAgreement(title, '2026-06-17')

        renderWithProviders(<UserStudyAgreements />)

        const row = await rowFor(title)
        expect(within(row).getByRole('link', { name: title })).toHaveStyle({ color: '#000000' })
    })

    it("lists a test study of the user's org as exempt, with no document to open", async () => {
        const title = `Test ${faker.string.alpha(6)}`
        const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
        const researchLab = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
        const { study } = await insertTestStudyOnly({
            org: { id: org.id, slug: org.slug, type: 'enclave' },
            submittedByOrg: researchLab,
            title,
            status: 'APPROVED',
            withStudyAgreement: false,
        })
        await db.updateTable('study').set({ isTestStudy: true }).where('id', '=', study.id).execute()

        renderWithProviders(<UserStudyAgreements />)

        const row = await rowFor(title)
        // Both date columns, since neither an effective nor an acknowledged date can exist.
        expect(within(row).getAllByText('Test study')).toHaveLength(2)
        expect(within(row).queryByRole('link', { name: /PDF/ })).toBeNull()
    })

    it('leaves a test study of an org the user does not belong to out', async () => {
        const title = `Foreign ${faker.string.alpha(6)}`
        const dataPartner = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
        const researchLab = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
        const { study } = await insertTestStudyOnly({
            org: dataPartner,
            submittedByOrg: researchLab,
            title,
            status: 'APPROVED',
            withStudyAgreement: false,
        })
        await db.updateTable('study').set({ isTestStudy: true }).where('id', '=', study.id).execute()
        await mockSessionWithTestData({ orgType: 'enclave' })

        renderWithProviders(<UserStudyAgreements />)

        await waitFor(() => expect(screen.getByText('You have not acknowledged any Study Agreement yet')).toBeDefined())
    })

    it('names the heading and the empty state the same for a user who has acknowledged nothing', async () => {
        await mockSessionWithTestData({ orgType: 'enclave' })

        renderWithProviders(<UserStudyAgreements />)

        expect(screen.getByRole('heading', { name: 'Study Agreement' })).toBeDefined()
        await waitFor(() => expect(screen.getByText('You have not acknowledged any Study Agreement yet')).toBeDefined())
    })

    it('leads with the newest study and flips on a Study ID click', async () => {
        const older = `Older ${faker.string.alpha(6)}`
        const newer = `Newer ${faker.string.alpha(6)}`
        const olderSeed = await seedAcknowledgedAgreement(older, '2026-02-02')
        const { dataPartner, restoreSession } = olderSeed
        // The older study's later ack would lead if the table still sorted by Acknowledged on.
        await setAckedAt(olderSeed.version.id, new Date('2026-08-01T12:00:00Z'))

        // Inserted second, so its v7 id sorts after the first's.
        const researchLab = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
        const { study } = await insertTestStudyOnly({
            org: dataPartner,
            submittedByOrg: researchLab,
            title: newer,
            status: 'APPROVED',
        })
        await mockSessionWithTestData({ isSiAdmin: true })
        const { version } = actionResult(
            await createLegalDocumentDraftAction({
                type: 'SLA',
                studyId: study.id,
                file: testUploadFile('agreement.pdf'),
            }),
        )
        actionResult(await publishLegalDocumentVersionAction({ versionId: version.id, signedAt: '2026-01-01' }))
        restoreSession()
        actionResult(await acknowledgeLegalDocumentAction({ versionId: version.id }))
        await setAckedAt(version.id, new Date('2026-03-01T12:00:00Z'))

        renderWithProviders(<UserStudyAgreements />)
        await rowFor(newer)

        await waitFor(() => expect(rowTitles()[0]).toContain(newer))

        fireEvent.click(tableHeader('Study ID'))

        await waitFor(() => expect(rowTitles()[0]).toContain(older))
    })

    it('marks the sortable columns with dark caret icons', async () => {
        await seedAcknowledgedAgreement(`Signed ${faker.string.alpha(6)}`, '2026-06-17')

        renderWithProviders(<UserStudyAgreements />)
        await waitFor(() => expect(rowTitles()).toHaveLength(1))

        const icons = [
            within(tableHeader('Study ID')).getByRole('img', { name: 'Sorted descending' }),
            within(tableHeader('Study title')).getByRole('img', { name: 'Not sorted' }),
        ]
        for (const icon of icons) {
            const svg = icon.querySelector('svg')
            // Phosphor's viewBox, so these are the dashboard's carets, not the library's default arrows.
            expect(svg).toHaveAttribute('viewBox', '0 0 256 256')
            expect(svg).toHaveStyle({ color: '#0d0d0d' })
        }
    })

    it('sorts by Study ID and Study title only', async () => {
        await seedAcknowledgedAgreement(`Signed ${faker.string.alpha(6)}`, '2026-06-17')

        renderWithProviders(<UserStudyAgreements />)
        await waitFor(() => expect(rowTitles()).toHaveLength(1))

        expect(isSortableHeader('Study ID')).toBe(true)
        expect(isSortableHeader('Study title')).toBe(true)
        expect(isSortableHeader('Effective on')).toBe(false)
        expect(isSortableHeader('Acknowledged on')).toBe(false)
    })
})
