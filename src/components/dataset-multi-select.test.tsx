import {
    createTestQueryClient,
    describe,
    expect,
    insertTestDataSource,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    vi,
    waitFor,
} from '@/tests/unit.helpers'
import { FormField } from '@/components/form-field'
import { DATASETS_LOAD_ERROR, DatasetMultiSelect, useDatasetsLoadError } from './dataset-multi-select'

describe('DatasetMultiSelect', () => {
    const renderField = (placeholder?: string) =>
        renderWithProviders(
            <DatasetMultiSelect id="datasets" value={[]} onChange={vi.fn()} placeholder={placeholder} />,
        )

    it('keeps the empty field visible when the caller asks for no placeholder text', () => {
        const { container } = renderField('')

        const field = container.querySelector('input#datasets')
        expect(field).not.toBeNull()
        expect(field).not.toHaveAttribute('data-type', 'hidden')
    })

    it('renders no visible placeholder text when the caller asks for none', () => {
        const { container } = renderField('')

        expect(container.querySelector('input#datasets')?.getAttribute('placeholder')?.trim()).toBe('')
    })

    it('still shows the placeholder a caller does supply', () => {
        const { container } = renderField('Select dataset(s) of interest')

        const field = container.querySelector('input#datasets')
        expect(field).toHaveAttribute('placeholder', 'Select dataset(s) of interest')
        expect(field).not.toHaveAttribute('data-type', 'hidden')
    })

    it('shows the dataset name, never its raw ID, for a saved value', async () => {
        const { org } = await mockSessionWithTestData()
        const dataSource = await insertTestDataSource({ orgId: org.id, name: 'Classroom Engagement Metrics' })

        renderWithProviders(
            <DatasetMultiSelect id="datasets" value={[dataSource.id]} onChange={vi.fn()} orgSlug={org.slug} />,
        )

        expect(screen.queryByText(dataSource.id)).toBeNull()
        expect(
            await screen.findByText('Classroom Engagement Metrics', { selector: '.mantine-Pill-label' }),
        ).toBeInTheDocument()
        expect(screen.queryByText(dataSource.id)).toBeNull()
    })

    it('shows an error, never the raw ID, when the dataset list fails to load', async () => {
        const savedId = '019ee5e6-3246-7927-8939-3e1a7925ea40'
        const FieldWithError = () => (
            <DatasetMultiSelect
                id="datasets"
                value={[savedId]}
                onChange={vi.fn()}
                orgSlug="no-such-org"
                error={useDatasetsLoadError('no-such-org')}
            />
        )

        const { container } = renderWithProviders(<FieldWithError />)

        expect(
            await screen.findByText(new RegExp(`^${DATASETS_LOAD_ERROR} Reference: [a-f0-9]{32}$`)),
        ).toBeInTheDocument()
        expect(screen.queryByText(savedId)).toBeNull()
        expect(container.querySelector('input#datasets')).toBeDisabled()
    })

    // FormField renders this field's help text and error outside the MultiSelect (OTTER-1080).
    const renderInFormField = (error?: string) =>
        renderWithProviders(
            <FormField inputId="datasets" label="Dataset(s) of interest" description="Pick datasets." error={error}>
                <DatasetMultiSelect id="datasets" value={[]} onChange={vi.fn()} error={error} suppressOwnError />
            </FormField>,
        )

    it('links the help text a surrounding FormField renders', () => {
        const { container } = renderInFormField()

        expect(container.querySelector('input#datasets')).toHaveAttribute('aria-describedby', 'datasets-description')
    })

    it('links the error a surrounding FormField renders ahead of the help text, and shows it once', () => {
        const { container } = renderInFormField('Select a dataset.')

        const input = container.querySelector('input#datasets')
        expect(input).toHaveAttribute('aria-invalid', 'true')
        expect(input).toHaveAttribute('aria-describedby', 'datasets-error datasets-description')
        expect(screen.getAllByText('Select a dataset.')).toHaveLength(1)
    })

    const LoadError = ({ orgSlug }: { orgSlug: string }) => <p>{useDatasetsLoadError(orgSlug)}</p>

    it('keeps its first reference when a refetch fails again', async () => {
        const queryClient = createTestQueryClient()
        renderWithProviders(<LoadError orgSlug="no-such-org" />, { queryClient })
        const shown = (await screen.findByText(/Reference: [a-f0-9]{32}$/)).textContent

        await queryClient.refetchQueries()
        await waitFor(() => expect(queryClient.isFetching()).toBe(0))

        expect(screen.getByText(/Reference:/).textContent).toBe(shown)
    })
})
