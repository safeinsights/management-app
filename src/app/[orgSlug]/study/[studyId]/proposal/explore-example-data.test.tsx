import {
    afterEach,
    cleanupWorkspaceDirs,
    createWorkspaceDir,
    describe,
    expect,
    insertTestStudyOnly,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    userEvent,
    waitForPendingQueries,
    within,
    writeWorkspaceFiles,
} from '@/tests/unit.helpers'
import { ExploreExampleData } from './explore-example-data'

const DATA_PARTNER = 'Rice University'

// The card's copy for this tab, verbatim: it differs from the Submit code FAQ on purpose.
const EXPLORE_FAQ: [question: string, answer: string][] = [
    [
        'What is the SafeInsights IDE?',
        'A research workspace built on VS Code. Use it to explore preloaded example data, build and test code (with the same libraries as a Data Partner’s secure enclave), ask an AI assistant, and preview outputs. Because code runs on example data, previews confirm the code works, not what the actual findings will be.',
    ],
    [
        'Who can use the SafeInsights IDE for a study?',
        'Each study’s IDE is assigned to the first person who launches it, and this single-user access carries over to the code page as well. Once launched, access cannot be shared or transferred. If working with a group, confirm who will be coding before anyone launches the IDE. If the assigned person becomes unavailable, contact support to discuss options.',
    ],
    [
        'What is example data?',
        'A dataset from a Data Partner that mirrors the structure of the real data in their secure enclave but uses made-up values. Code can be tested against it safely, without accessing real data or using an enclave run. Because the values are not real, example outputs will differ from actual findings.',
    ],
    [
        'How can example data be explored?',
        'Example data is already loaded in the IDE, but it cannot be viewed directly. Query it with code to explore its structure and values.',
    ],
    [
        'When can code run on the full dataset?',
        `Right now, code runs on example data. It can run on the full dataset after ${DATA_PARTNER} approves the proposal and code.`,
    ],
    [
        'What happens to the code after the proposal is submitted?',
        'All files stay available after the proposal is submitted. Once the proposal is approved, move to the next step and continue from the exact same point.',
    ],
    [
        'What is the main file template?',
        `A template from ${DATA_PARTNER} that connects to their dataset. It is listed below and is preloaded as the starting point when clicking Launch IDE. Leave the fixed setup code unchanged, or the code will not work correctly. The rest is a working example with reference notes that can be edited or replaced.`,
    ],
    [
        'Is work saved after closing this tab or the IDE?',
        "Yes. All progress is automatically saved in the study's workspace, so it is safe to log out or close either the SafeInsights tab or IDE tab and pick up from the same point.",
    ],
]

describe('ExploreExampleData', () => {
    const workspaceRoots: string[] = []
    afterEach(() => cleanupWorkspaceDirs(workspaceRoots))

    const renderPanel = async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyOnly({ org, researcherId: user.id, status: 'DRAFT' })
        const root = await createWorkspaceDir('explore-example-data')
        workspaceRoots.push(root)
        await writeWorkspaceFiles(root, study.id, { 'main.R': 'print(1)' })

        renderWithProviders(
            <ExploreExampleData
                isVisible
                studyId={study.id}
                dataPartnerName={DATA_PARTNER}
                isFaqFirstVisit={false}
                videoDurationMinutes={null}
            />,
        )
        // The files follow the template copy, which runs as the tab opens.
        await waitForPendingQueries()
    }

    it('opens with the intro and the outputs warning, which cannot be dismissed', async () => {
        await renderPanel()

        expect(
            screen.getByText(
                `Use ${DATA_PARTNER}'s example data to check whether the full dataset includes what the research question needs. Develop and test code here before submitting the proposal.`,
            ),
        ).toBeInTheDocument()
        const warning = screen.getByTestId('status-alert')
        expect(warning).toHaveTextContent(
            'Important: Outputs generated from example data are not valid for publication or research conclusions.',
        )
        expect(within(warning).queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
    })

    it.each(EXPLORE_FAQ)('answers "%s" for this stage', async (question, answer) => {
        await renderPanel()

        await userEvent.setup().click(screen.getByRole('button', { name: /New to SafeInsights IDE/ }))

        const section = await screen.findByTestId(`faq-section-${question}`)
        expect(section).toHaveTextContent(`${question}${answer}`)
    })

    it('lists the workspace under "Files" with Launch IDE and no way to upload', async () => {
        await renderPanel()

        expect(await screen.findByText('main.R')).toBeInTheDocument()
        const files = screen.getByTestId('your-files-section')
        expect(within(files).getByRole('heading', { name: 'Files' })).toBeInTheDocument()
        expect(within(files).getByRole('button', { name: /launch ide/i })).toBeInTheDocument()
        expect(screen.queryByTestId('already-have-code')).not.toBeInTheDocument()
    })
})
