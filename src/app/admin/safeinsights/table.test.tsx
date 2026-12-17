import { notifications } from '@mantine/notifications'
import {
    db,
    describe,
    expect,
    faker,
    insertTestOrg,
    insertTestStudyOnly,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    tableHeader,
    userEvent,
    waitFor,
    within,
} from '@/tests/unit.helpers'
import { isFusionEnabledOrg } from '@/server/db/fusion-flags'
import { OrgsAdminTable } from './table'

describe('OrgsAdminTable', () => {
    it('marks its sortable columns with the shared dark carets', async () => {
        const org = await insertTestOrg({ slug: faker.string.alpha(10), name: `Org ${faker.string.alpha(8)}` })
        await mockSessionWithTestData({ isSiAdmin: true })

        renderWithProviders(<OrgsAdminTable />)
        await screen.findByText(org.name)

        const icons = [
            within(tableHeader('Name')).getByRole('img', { name: 'Sorted ascending' }),
            within(tableHeader('Slug')).getByRole('img', { name: 'Not sorted' }),
        ]
        for (const icon of icons) {
            const svg = icon.querySelector('svg')
            expect(svg).toHaveAttribute('viewBox', '0 0 256 256')
            expect(svg).toHaveStyle({ color: '#0d0d0d' })
        }
    })

    it('explains a refused delete in an error toast', async () => {
        const org = await insertTestOrg({ slug: faker.string.alpha(10), name: `Org ${faker.string.alpha(8)}` })
        await insertTestStudyOnly({ org })
        await mockSessionWithTestData({ isSiAdmin: true })

        renderWithProviders(<OrgsAdminTable />)
        await userEvent.click(await screen.findByRole('button', { name: `Delete ${org.name}` }))
        await userEvent.click(await screen.findByRole('button', { name: /yes/i, hidden: true }))

        await waitFor(() => {
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({
                    title: 'Failed to delete organization',
                    message: expect.stringContaining("so it can't be deleted"),
                }),
            )
        })
        expect(screen.getByText(org.name)).toBeInTheDocument()
    })

    it('turns fusion on for one organization from its row', async () => {
        const org = await insertTestOrg({ slug: faker.string.alpha(10), name: `Org ${faker.string.alpha(8)}` })
        await mockSessionWithTestData({ isSiAdmin: true })

        renderWithProviders(<OrgsAdminTable />)
        const fusionSwitch = await screen.findByRole('switch', { name: `Fusion enabled for ${org.name}` })
        expect(fusionSwitch).not.toBeChecked()

        await userEvent.click(fusionSwitch)

        await waitFor(() =>
            expect(screen.getByRole('switch', { name: `Fusion enabled for ${org.name}` })).toBeChecked(),
        )
        expect(await isFusionEnabledOrg(db, org.id)).toBe(true)
    })

    it('names the close button of the add and edit organization modals', async () => {
        const org = await insertTestOrg({ slug: faker.string.alpha(10), name: `Org ${faker.string.alpha(8)}` })
        await mockSessionWithTestData({ isSiAdmin: true })

        renderWithProviders(<OrgsAdminTable />)
        await screen.findByText(org.name)

        await userEvent.click(screen.getByRole('button', { name: 'Add new organization' }))
        const addModal = await screen.findByRole('dialog', { name: 'Add organization' })
        await userEvent.click(within(addModal).getByRole('button', { name: 'Close' }))
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

        await userEvent.click(screen.getByRole('button', { name: `Edit ${org.name}` }))
        const editModal = await screen.findByRole('dialog', { name: `Edit ${org.name}` })
        expect(within(editModal).getByRole('button', { name: 'Close' })).toBeInTheDocument()
    })
})
