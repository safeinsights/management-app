import { act, describe, expect, it, renderWithProviders, screen } from '@/tests/unit.helpers'
import { UsersTableView } from './users-table-view'

describe('UsersTableView', () => {
    it('explains the permission levels to a keyboard user', async () => {
        renderWithProviders(
            <UsersTableView
                users={[]}
                sort={{ columnAccessor: 'fullName', direction: 'asc' }}
                onSortChange={() => {}}
                renderPermission={() => null}
            />,
        )

        act(() => screen.getByRole('button', { name: 'About permissions' }).focus())

        expect(await screen.findByText(/Shows someone’s permissions within the organization/)).toBeInTheDocument()
    })
})
