import { describe, expect, it, renderWithProviders, screen, userEvent, vi, within } from '@/tests/unit.helpers'
import type { StudyCodeIDE } from '@/hooks/use-ide-files'
import { showsLaunchIdeControl } from './study-code-files'
import { SELECT_MAIN_FILE_MESSAGE, SUBMIT_CODE_ERROR_ID } from './submit-code-error'
import { YourFilesSection } from './your-files-section'

const sampleFiles = [
    { name: 'main.R', size: 10, mtime: '2026-04-20T12:00:00Z' },
    { name: 'helper.R', size: 10, mtime: '2026-04-20T12:00:00Z' },
]

function createMockIde(overrides: Partial<StudyCodeIDE> = {}): StudyCodeIDE {
    return {
        launchWorkspace: vi.fn(),
        abandonLaunch: vi.fn(),
        isLaunching: false,
        launchError: null,
        launchErrorEventId: null,
        launchFailureReason: null,
        clearLaunchError: vi.fn(),
        launchStatus: undefined,
        launchLastUpdatedAt: null,
        launchBuildLog: '',
        launchAgentLog: '',
        isLoadingFiles: false,
        showEmptyState: false,
        lastModified: null,
        files: ['main.R', 'helper.R'],
        fileDetails: sampleFiles,
        jobCreatedAt: null,
        mainFile: '',
        setMainFile: vi.fn(),
        removeFile: vi.fn(),
        viewFile: vi.fn(),
        downloadFile: vi.fn(),
        canEditInIde: true,
        isIdeClaimed: false,
        ideOwnerName: null,
        templateFileNames: [],
        editFileInIde: vi.fn(),
        viewingFile: null,
        closeFileViewer: vi.fn(),
        uploadFiles: vi.fn(),
        pendingDuplicate: null,
        resolveDuplicate: vi.fn(),
        isUploading: false,
        saveStatus: 'idle' as const,
        isDeleting: false,
        canSubmit: false,
        submitDisabledReason: null,
        submitDirectly: vi.fn(),
        isDirectSubmitting: false,
        filesChanged: false,
        userEditedFiles: false,
        starterFiles: [],
        ...overrides,
    }
}

const launchIde = () => screen.queryByRole('button', { name: /launch ide/i })

describe('YourFilesSection', () => {
    describe('as its own card (Submit code)', () => {
        it('renders the Launch IDE control in the section header', () => {
            renderWithProviders(<YourFilesSection ide={createMockIde()} dataPartnerName="Test Data Partner" />)

            const section = screen.getByTestId('your-files-section')
            expect(within(section).getByRole('button', { name: /launch ide/i })).toBeInTheDocument()
            expect(within(section).getByTestId('your-files-divider')).toBeInTheDocument()
        })

        it('hides Launch IDE in view-only mode', () => {
            renderWithProviders(
                <YourFilesSection ide={createMockIde()} dataPartnerName="Test Data Partner" isEditable={false} />,
            )

            expect(launchIde()).not.toBeInTheDocument()
        })

        it('carries no description unless one is given', () => {
            renderWithProviders(<YourFilesSection ide={createMockIde()} dataPartnerName="Test Data Partner" />)

            expect(
                within(screen.getByTestId('your-files-section')).getByRole('heading', { name: 'Files' }),
            ).toBeInTheDocument()
            expect(screen.queryByText(/View and manage your code files/)).not.toBeInTheDocument()
        })
    })

    // OTTER-778: /resubmit nests this inside the step header panel, which supplies the card and the
    // Launch IDE — a second one here would put two on screen.
    describe('nested in another panel (Edit code)', () => {
        it('renders no Launch IDE of its own', () => {
            renderWithProviders(
                <YourFilesSection ide={createMockIde()} dataPartnerName="Test Data Partner" layout="nested" />,
            )

            expect(launchIde()).not.toBeInTheDocument()
        })

        it('drops the card rule and shows the description under the title', () => {
            renderWithProviders(
                <YourFilesSection
                    ide={createMockIde()}
                    dataPartnerName="Test Data Partner"
                    description="View and manage your code files."
                    layout="nested"
                />,
            )

            const section = screen.getByTestId('your-files-section')
            expect(within(section).getByRole('heading', { name: 'Files' })).toBeInTheDocument()
            expect(section).toHaveTextContent('View and manage your code files.')
            expect(within(section).queryByTestId('your-files-divider')).not.toBeInTheDocument()
        })

        it('still renders the files table and the upload affordance', () => {
            renderWithProviders(
                <YourFilesSection ide={createMockIde()} dataPartnerName="Test Data Partner" layout="nested" />,
            )

            expect(screen.getByText('main.R')).toBeInTheDocument()
            expect(screen.getByTestId('already-have-code')).toBeInTheDocument()
        })
    })

    describe('on Explore example data', () => {
        it('titles the section "Files" and keeps Launch IDE in its header', () => {
            renderWithProviders(
                <YourFilesSection ide={createMockIde()} dataPartnerName="Test Data Partner" layout="explore" />,
            )

            const section = screen.getByTestId('your-files-section')
            expect(within(section).getByRole('heading', { name: 'Files' })).toBeInTheDocument()
            expect(within(section).getByRole('button', { name: /launch ide/i })).toBeInTheDocument()
        })

        it('lists the files with no upload and no main file to choose', () => {
            renderWithProviders(
                <YourFilesSection ide={createMockIde()} dataPartnerName="Test Data Partner" layout="explore" />,
            )

            expect(screen.getByText('main.R')).toBeInTheDocument()
            expect(screen.queryByTestId('already-have-code')).not.toBeInTheDocument()
            expect(screen.queryByRole('radiogroup', { name: 'Main file' })).not.toBeInTheDocument()
            expect(screen.queryByRole('radio')).not.toBeInTheDocument()
        })

        // No star to move here, so the template stays undeletable until approval, as the Figma Explore frame shows.
        it('keeps delete off the main file and on for the others', async () => {
            const user = userEvent.setup()
            const removeFile = vi.fn()
            renderWithProviders(
                <YourFilesSection
                    ide={createMockIde({ mainFile: 'main.R', templateFileNames: ['main.R'], removeFile })}
                    dataPartnerName="Test Data Partner"
                    layout="explore"
                />,
            )

            const deleteMain = screen.getByRole('button', { name: 'Delete main.R' })
            expect(deleteMain).toBeDisabled()
            await user.hover(deleteMain)
            expect(
                await screen.findByText('Main file cannot be deleted. Set another file as main first.'),
            ).toBeInTheDocument()

            await user.click(screen.getByRole('button', { name: 'Delete helper.R' }))
            const dialog = await screen.findByRole('dialog', { name: 'Delete file?' })
            await user.click(within(dialog).getByRole('button', { name: 'Delete file' }))
            expect(removeFile).toHaveBeenCalledWith('helper.R')
        })

        it('keeps Launch IDE and the table, not the upload view, before the workspace has a file', () => {
            renderWithProviders(
                <YourFilesSection
                    ide={createMockIde({ files: [], fileDetails: [], showEmptyState: true })}
                    dataPartnerName="Test Data Partner"
                    layout="explore"
                />,
            )

            expect(launchIde()).toBeInTheDocument()
            expect(screen.getByRole('columnheader', { name: 'File name' })).toBeInTheDocument()
            expect(screen.queryByText('Upload your files')).not.toBeInTheDocument()
        })
    })

    it('shows an image preview when viewing a png file (OTTER-516)', () => {
        const contents = new TextEncoder().encode('fake-png-bytes').buffer
        renderWithProviders(
            <YourFilesSection
                ide={createMockIde({ viewingFile: { name: 'plot.png', contents } })}
                dataPartnerName="Test Data Partner"
            />,
        )
        expect(screen.getByAltText('plot.png')).toBeInTheDocument()
    })

    it('shows a text preview when viewing a code file', () => {
        const contents = new TextEncoder().encode('print(1)').buffer
        renderWithProviders(
            <YourFilesSection
                ide={createMockIde({ viewingFile: { name: 'main.R', contents } })}
                dataPartnerName="Test Data Partner"
            />,
        )
        expect(screen.getByText(/print/)).toBeInTheDocument()
    })
})

describe('submit error', () => {
    it('names the blocked reason inside the files card', () => {
        renderWithProviders(
            <YourFilesSection
                ide={createMockIde()}
                dataPartnerName="Test Data Partner"
                submitError={SELECT_MAIN_FILE_MESSAGE}
            />,
        )

        expect(screen.getByText(SELECT_MAIN_FILE_MESSAGE)).toBeInTheDocument()
    })

    // /resubmit nests the card, and the error has to survive that layout too.
    it('names it when nested as well', () => {
        renderWithProviders(
            <YourFilesSection
                ide={createMockIde()}
                dataPartnerName="Test Data Partner"
                submitError={SELECT_MAIN_FILE_MESSAGE}
                layout="nested"
            />,
        )

        expect(screen.getByText(SELECT_MAIN_FILE_MESSAGE)).toBeInTheDocument()
    })

    it('renders the live region empty when nothing is blocked', () => {
        renderWithProviders(<YourFilesSection ide={createMockIde()} dataPartnerName="Test Data Partner" />)

        expect(screen.queryByText(SELECT_MAIN_FILE_MESSAGE)).not.toBeInTheDocument()
        expect(document.getElementById(SUBMIT_CODE_ERROR_ID)).toBeInTheDocument()
    })
})

describe('showsLaunchIdeControl', () => {
    it('shows only once the files have loaded', () => {
        expect(showsLaunchIdeControl({ ide: createMockIde() })).toBe(true)
        expect(showsLaunchIdeControl({ ide: createMockIde({ isLoadingFiles: true }) })).toBe(false)
        expect(showsLaunchIdeControl({ ide: createMockIde({ showEmptyState: true }) })).toBe(false)
    })

    it('is off for a view-only screen or a study with no code environment', () => {
        expect(showsLaunchIdeControl({ ide: createMockIde(), isEditable: false })).toBe(false)
        expect(showsLaunchIdeControl({ ide: createMockIde(), showLaunchIde: false })).toBe(false)
    })
})
