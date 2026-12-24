import {
    act,
    renderWithProviders,
    faker,
    db,
    describe,
    expect,
    fireEvent,
    insertTestOrg,
    it,
    mockSessionWithTestData,
    screen,
    userEvent,
    vi,
    waitFor,
} from '@/tests/unit.helpers'
import { useTanStackQuery, type FC } from '@/common'
import { EditOrgForm } from './edit-org-form'
import { queryKeys } from '@/lib/query-keys'

const OrgsListObserver: FC<{ queryFn: () => Promise<unknown[]> }> = ({ queryFn }) => {
    useTanStackQuery({ queryKey: queryKeys.orgs(), queryFn, initialData: [] })
    return null
}

const mockOrg = {
    id: '1',
    slug: 'test',
    email: faker.internet.email(),
    name: 'test',
    type: 'enclave' as const,
    settings: { publicKey: 'junk' },
    totalUsers: 0,
    totalStudies: 0,
    totalCodeEnvs: 0,
    totalDataSources: 0,
}

describe('EditOrgForm', () => {
    it('renders form fields correctly', () => {
        renderWithProviders(<EditOrgForm org={mockOrg} />)
        const slugInput = screen.getByPlaceholderText('Enter slug')
        expect(slugInput).toBeDefined()
    })

    it('disables the slug field if org has an id', () => {
        renderWithProviders(<EditOrgForm org={{ ...mockOrg, id: '123' }} />)
        const slugInput = screen.getByPlaceholderText('Enter slug')
        expect(slugInput).toHaveProperty('disabled')
    })

    it('populates form fields with org data', () => {
        renderWithProviders(<EditOrgForm org={mockOrg} />)

        const slugInput = screen.getByPlaceholderText('Enter slug') as HTMLInputElement
        expect(slugInput.value).toBe(mockOrg.slug)

        const inputs = screen.getAllByRole('textbox') as HTMLInputElement[]
        const [, nameInput, emailInput] = inputs

        const publicKeyTextarea = screen.getByPlaceholderText('Enter your public key') as HTMLTextAreaElement

        const typeSelect = screen.getByDisplayValue('Enclave (Data Partner)')

        expect(nameInput.value).toBe(mockOrg.name)
        expect(emailInput.value).toBe(mockOrg.email)
        expect(publicKeyTextarea.value).toBe((mockOrg.settings as { publicKey: string }).publicKey)
        expect(typeSelect).toBeDefined()
    })

    it('allows updating form fields', () => {
        renderWithProviders(<EditOrgForm org={mockOrg} />)

        const inputs = screen.getAllByRole('textbox') as HTMLInputElement[]
        const [slugInput, nameInput, emailInput] = inputs

        const publicKeyTextarea = screen.getByPlaceholderText('Enter your public key') as HTMLTextAreaElement

        fireEvent.change(slugInput, { target: { value: 'new-slug' } })
        fireEvent.change(nameInput, { target: { value: 'New Name' } })
        fireEvent.change(emailInput, { target: { value: 'new@example.com' } })
        fireEvent.change(publicKeyTextarea, { target: { value: 'new-key' } })

        expect(slugInput.value).toBe('new-slug')
        expect(nameInput.value).toBe('New Name')
        expect(emailInput.value).toBe('new@example.com')
        expect(publicKeyTextarea.value).toBe('new-key')
    })

    it('completes before the organizations list finishes refetching', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        const org = await insertTestOrg({ slug: `edit-org-${faker.string.uuid()}`, type: 'lab' })
        let finishRefetch = () => {}
        const refetchOrgs = vi.fn(
            () =>
                new Promise<unknown[]>((resolve) => {
                    finishRefetch = () => resolve([])
                }),
        )
        const onComplete = vi.fn()

        renderWithProviders(
            <>
                <OrgsListObserver queryFn={refetchOrgs} />
                <EditOrgForm
                    org={{
                        id: org.id,
                        slug: org.slug,
                        name: org.name,
                        email: org.email,
                        type: org.type,
                        settings: org.settings,
                        totalUsers: 0,
                        totalStudies: 0,
                        totalCodeEnvs: 0,
                        totalDataSources: 0,
                    }}
                    onCompleteAction={onComplete}
                />
            </>,
        )

        const nameInput = screen.getByPlaceholderText('Enter your name')
        await userEvent.clear(nameInput)
        await userEvent.type(nameInput, 'Renamed Org')
        await userEvent.click(screen.getByRole('button', { name: 'Submit' }))

        await waitFor(() => expect(onComplete).toHaveBeenCalledOnce())
        expect(refetchOrgs).toHaveBeenCalledOnce()
        await act(async () => finishRefetch())

        const saved = await db.selectFrom('org').select('name').where('id', '=', org.id).executeTakeFirstOrThrow()
        expect(saved.name).toBe('Renamed Org')
    })

    it('saves the fusion switch and keeps the public key', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        const org = await insertTestOrg({ slug: `edit-org-${faker.string.uuid()}`, type: 'enclave' })
        const publicKey = (org.settings as { publicKey: string }).publicKey
        const onComplete = vi.fn()

        renderWithProviders(
            <EditOrgForm
                org={{
                    id: org.id,
                    slug: org.slug,
                    name: org.name,
                    email: org.email,
                    type: org.type,
                    settings: org.settings,
                    totalUsers: 0,
                    totalStudies: 0,
                    totalCodeEnvs: 0,
                    totalDataSources: 0,
                }}
                onCompleteAction={onComplete}
            />,
        )

        const fusionSwitch = screen.getByRole('switch', { name: /^Fusion enabled/ })
        expect(fusionSwitch).not.toBeChecked()
        await userEvent.click(fusionSwitch)
        await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
        await waitFor(() => expect(onComplete).toHaveBeenCalledOnce())

        const saved = await db.selectFrom('org').select('settings').where('id', '=', org.id).executeTakeFirstOrThrow()
        expect(saved.settings).toEqual({ publicKey, fusionEnabled: true })
    })

    it('shows the fusion switch on for an org that already has it', () => {
        renderWithProviders(<EditOrgForm org={{ ...mockOrg, settings: { publicKey: 'junk', fusionEnabled: true } }} />)

        expect(screen.getByRole('switch', { name: /^Fusion enabled/ })).toBeChecked()
    })
})
