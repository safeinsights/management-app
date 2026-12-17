import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import {
    actionResult,
    afterEach,
    cleanupWorkspaceDirs,
    createWorkspaceDir,
    db,
    describe,
    expect,
    faker,
    insertTestCodeEnv,
    insertTestOrg,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    userEvent,
    waitFor,
} from '@/tests/unit.helpers'
import { disabledReasonOf, mainFileOf, uploadRefusalOf, useFusionSourceCode } from '@/hooks/use-fusion-source-code'
import { onSaveDraftStudyAction } from '@/server/actions/study-proposal.actions'
import { setOrgFusionEnabled } from '@/server/db/fusion-flags'
import { FusionSourceCodeSection } from './fusion-source-code-section'

const workspaceRoots: string[] = []

afterEach(async () => {
    await cleanupWorkspaceDirs(workspaceRoots)
})

const insertOrg = async (type: 'enclave' | 'lab', name: string) => {
    const org = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type, name })
    await setOrgFusionEnabled(db, { orgId: org.id, enabled: true })
    if (type === 'enclave') await insertTestCodeEnv({ orgId: org.id, language: 'R', isTesting: false })
    return org
}

// An approved fusion study with one source, which already has two files in its folder.
const setup = async () => {
    const suffix = faker.string.alpha(6)
    const lab = await insertOrg('lab', `Lab ${suffix}`)
    const destination = await insertOrg('enclave', `Destination ${suffix}`)
    const source = await insertOrg('enclave', `Source ${suffix}`)
    await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
    const { studyId } = actionResult(
        await onSaveDraftStudyAction({
            orgSlug: destination.slug,
            submittingOrgSlug: lab.slug,
            studyInfo: { title: 'Fusion study', piName: 'PI', language: 'R' },
            fusionSourceOrgSlugs: [source.slug],
        }),
    )
    await db.updateTable('study').set({ status: 'APPROVED' }).where('id', '=', studyId).execute()

    const root = await createWorkspaceDir('fusion-section')
    workspaceRoots.push(root)
    const dir = path.join(root, studyId, 'fusion', source.slug)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'first.R'), 'a')
    await fs.writeFile(path.join(dir, 'second.R'), 'b')
    return { studyId, source, destination }
}

const Harness = ({ studyId, isFusion }: { studyId: string; isFusion: boolean }) => {
    const fusion = useFusionSourceCode({ studyId, isFusion })
    return (
        <>
            <FusionSourceCodeSection fusion={fusion} description="Code for every other Data Partner" isEditable />
            <p data-testid="reason">{fusion.disabledReason}</p>
        </>
    )
}

describe('FusionSourceCodeSection', () => {
    it('lists the source files and asks for a main file until one is picked', async () => {
        const { studyId, source } = await setup()
        renderWithProviders(<Harness studyId={studyId} isFusion />)

        expect(await screen.findByRole('tab', { name: source.name })).toBeInTheDocument()
        expect(await screen.findByText('first.R')).toBeInTheDocument()
        expect(screen.getByTestId('reason')).toHaveTextContent(`Select a main file for ${source.name}`)

        await userEvent.click(screen.getByRole('radio', { name: `Use second.R as the main file for ${source.name}` }))

        await waitFor(() => expect(screen.getByTestId('reason')).toBeEmptyDOMElement())
    })

    it('removes a file', async () => {
        const { studyId, source } = await setup()
        renderWithProviders(<Harness studyId={studyId} isFusion />)

        await userEvent.click(await screen.findByRole('button', { name: `Delete first.R for ${source.name}` }))

        await waitFor(() => expect(screen.queryByText('first.R')).not.toBeInTheDocument())
        expect(screen.getByText('second.R')).toBeInTheDocument()
    })

    it('renders nothing for an ordinary study', async () => {
        const { studyId } = await setup()
        renderWithProviders(<Harness studyId={studyId} isFusion={false} />)

        expect(screen.queryByTestId('fusion-source-code-section')).not.toBeInTheDocument()
        expect(screen.getByTestId('reason')).toBeEmptyDOMElement()
    })
})

it('refuses a wrong type, an oversized file and a name already taken, each by its own reason', () => {
    const file = (name: string, size = 1) => new File(['x'.repeat(size)], name)
    expect(uploadRefusalOf(file('notes.docx'), [])).toContain('Accepted formats')
    expect(uploadRefusalOf(file('big.R', 4 * 1024 * 1024), [])).toContain('Maximum file size')
    expect(uploadRefusalOf(file('a.R'), ['a.R'])).toContain('already exists')
    expect(uploadRefusalOf(file('a.R'), ['b.R'])).toBeNull()
})

describe('the main file of a source', () => {
    const source = (names: string[], submittedMainFileName: string | null = null) => ({
        slug: 'source',
        name: 'Source',
        files: names.map((name) => ({ name, size: 1, mtime: '' })),
        submittedMainFileName,
        submittedFileNames: [],
    })

    it('is the only file, then the choice, then what was submitted last', () => {
        expect(mainFileOf(source(['only.R']), undefined)).toBe('only.R')
        expect(mainFileOf(source(['a.R', 'b.R']), undefined)).toBe('')
        expect(mainFileOf(source(['a.R', 'b.R'], 'b.R'), undefined)).toBe('b.R')
        expect(mainFileOf(source(['a.R', 'b.R'], 'b.R'), 'a.R')).toBe('a.R')
        // A choice whose file has since been deleted no longer counts.
        expect(mainFileOf(source(['a.R', 'b.R']), 'gone.R')).toBe('')
    })

    it('names the first Data Partner that still needs something', () => {
        expect(disabledReasonOf([{ name: 'One', files: [], mainFile: '' }])).toBe('Add the code that will run at One')
        expect(disabledReasonOf([{ name: 'One', files: [1], mainFile: '' }])).toBe('Select a main file for One')
        expect(disabledReasonOf([{ name: 'One', files: [1], mainFile: 'a.R' }])).toBeNull()
    })
})
