import { describe, expect, it } from 'vitest'
import { renderWithProviders, screen, userEvent, waitFor } from '@/tests/unit.helpers'
import { fieldErrorId } from '@/components/form-field'
import { useForm, zodResolver } from '@/common'
import {
    REQUIRED_NOTE_ERROR,
    RESUBMIT_NOTE_MAX_CHARACTERS,
    initialResubmitNoteValue,
    resubmitNoteSchema,
    resubmissionNoteToLexicalJson,
    type ResubmitNoteValue,
} from '@/schema/resubmission-note'
import { CollaborativeResubmissionNoteSection } from './collaborative-resubmission-note-section'
import type { ResubmissionNoteAutosaveStatus } from './resubmission-note-card'
import { overCharacterLimitError } from '@/lib/field-limits'

const STUDY_ID = '11111111-1111-4111-8111-111111111111'
const SAVED = { isSaving: false, lastSavedAt: new Date('2026-05-20T10:15:00Z') }

// Mirrors EditResubmitProvider: no validateInputOnChange, so the section itself owns the live
// over-limit rule (OTTER-762).
function Harness({
    initialNote = '',
    initialError,
    // lastSavedAt is non-null by default so the saved indicator WOULD render were it not for the
    // collaborative-mode gate, which keeps the absence assertion meaningful.
    autosaveStatus = SAVED,
}: {
    initialNote?: string
    initialError?: string
    autosaveStatus?: ResubmissionNoteAutosaveStatus
}) {
    const noteForm = useForm<ResubmitNoteValue>({
        validate: zodResolver(resubmitNoteSchema),
        initialValues: {
            ...initialResubmitNoteValue,
            resubmissionNote: resubmissionNoteToLexicalJson(initialNote),
        },
        // `initialErrors` rather than assigning to `form.errors`, which Mantine exposes as read-only.
        initialErrors: initialError ? { resubmissionNote: initialError } : {},
    })

    return (
        <>
            <CollaborativeResubmissionNoteSection
                studyId={STUDY_ID}
                docName={`proposal-${STUDY_ID}-resubmission-note-v2`}
                noteForm={noteForm}
                orgName="Rice University"
                initialNote={initialNote}
                websocketProvider={null}
                autosaveStatus={autosaveStatus}
            />
            {/* Stands in for the footer's Resubmit, which validates the whole form on click. */}
            <button onClick={() => noteForm.validate()}>Resubmit probe</button>
            {/* The editor reports a blur only when focus lands outside the whole widget, so the
                test needs somewhere else to put it. */}
            <button type="button">Elsewhere</button>
        </>
    )
}

const renderSection = (props: Partial<React.ComponentProps<typeof Harness>> = {}) =>
    renderWithProviders(<Harness {...props} />)

const renderSingleUserSection = (props: Partial<React.ComponentProps<typeof Harness>> = {}) =>
    renderWithProviders(<Harness {...props} />, { singleUserEditing: true })

const findEditor = () => screen.findByLabelText('Resubmission note')

const clickResubmit = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Resubmit probe' }))

const blur = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Elsewhere' }))

describe('CollaborativeResubmissionNoteSection', () => {
    it('renders the section title with the required indicator', () => {
        renderSection()
        expect(screen.getByRole('heading', { name: /Resubmission note/ })).toBeInTheDocument()
        expect(screen.getByLabelText('required')).toBeInTheDocument()
    })

    it('names the data partner in the guidance copy', () => {
        renderSection()
        expect(screen.getByText(/feedback from Rice University/)).toBeInTheDocument()
    })

    it('renders a vertical resize handle on the editor', () => {
        renderSingleUserSection()
        const surface = document.querySelector('.collaborative-editor-container') as HTMLElement
        expect(surface).toHaveAttribute('data-resizable')
    })

    it('does not render the section-level autosave indicator in collaborative mode', () => {
        renderSection()
        expect(screen.queryByTestId('autosave-status')).not.toBeInTheDocument()
    })

    it('renders the section-level autosave indicator in single-user mode once a draft has been saved', () => {
        renderSingleUserSection()
        expect(screen.getByTestId('autosave-status')).toHaveTextContent('All changes saved')
    })

    it('hides the autosave indicator while a validation error is showing (OTTER-674)', () => {
        renderSingleUserSection({ initialError: 'A resubmission note is required.' })
        expect(screen.getByText('A resubmission note is required.')).toBeInTheDocument()
        expect(screen.queryByTestId('autosave-status')).not.toBeInTheDocument()
    })

    it('renders the error in the same footer row as the character counter (OTTER-674)', () => {
        renderSingleUserSection({ initialError: 'A resubmission note is required.' })
        const errorBox = document.getElementById(fieldErrorId('resubmissionNote'))
        expect(errorBox).toHaveTextContent('A resubmission note is required.')
        expect(errorBox?.parentElement).toContainElement(screen.getByText(`0/${RESUBMIT_NOTE_MAX_CHARACTERS}`))
    })

    it('renders the single-user autosave indicator in the same footer row as the character counter', () => {
        renderSingleUserSection()
        const region = screen.getByTestId('autosave-live-region')
        expect(region).toContainElement(screen.getByTestId('autosave-status'))
        expect(region.parentElement).toContainElement(screen.getByText(`0/${RESUBMIT_NOTE_MAX_CHARACTERS}`))
    })

    it('keeps the live region mounted through a validation error, so a later save is announced (OTTER-675)', () => {
        renderSingleUserSection({ initialError: 'A resubmission note is required.' })
        expect(screen.getByTestId('autosave-live-region')).toBeEmptyDOMElement()
    })

    it('mounts no live region at all in collaborative mode, where the editor owns one', () => {
        renderSection()
        expect(screen.queryByTestId('autosave-live-region')).not.toBeInTheDocument()
    })
})

describe('CollaborativeResubmissionNoteSection character limit', () => {
    const OVER_LIMIT_ERROR = overCharacterLimitError('Resubmission note', RESUBMIT_NOTE_MAX_CHARACTERS)

    it('seeds the counter from the draft, excluding whitespace at its ends', () => {
        renderSingleUserSection({ initialNote: '  hello  ' })
        expect(screen.getByText(`5/${RESUBMIT_NOTE_MAX_CHARACTERS}`)).toBeInTheDocument()
    })

    it('names the counter in the editor aria-describedby', async () => {
        renderSingleUserSection()
        const editor = await screen.findByLabelText('Resubmission note')
        const counter = screen.getByText(`0/${RESUBMIT_NOTE_MAX_CHARACTERS}`)
        expect(editor.getAttribute('aria-describedby')).toContain(counter.id)
    })

    it('announces the over-limit message politely', () => {
        renderSingleUserSection({ initialError: OVER_LIMIT_ERROR })
        const message = screen.getByText(OVER_LIMIT_ERROR)
        expect(message.closest('[aria-live="polite"]')).not.toBeNull()
    })

    // The form no longer validates per keystroke (OTTER-762), so the section has to raise this
    // one itself while the caret is still in the field.
    it('raises the over-limit message while typing, before focus leaves the field', async () => {
        const user = userEvent.setup()
        renderSingleUserSection()

        const editor = await screen.findByLabelText('Resubmission note')
        await user.click(editor)
        await user.paste('x'.repeat(RESUBMIT_NOTE_MAX_CHARACTERS + 1))

        expect(await screen.findByText(OVER_LIMIT_ERROR)).toBeInTheDocument()
    })

    // The message used to be stored right after setFieldValue had queued a clear of the same
    // field, so Mantine's dedupe dropped it on every other keystroke (OTTER-777).
    it('keeps the message through the keystrokes that follow', async () => {
        const user = userEvent.setup()
        renderSingleUserSection()

        const editor = await screen.findByLabelText('Resubmission note')
        await user.click(editor)
        await user.paste('x'.repeat(RESUBMIT_NOTE_MAX_CHARACTERS + 1))
        expect(await screen.findByText(OVER_LIMIT_ERROR)).toBeInTheDocument()

        await user.paste('y')
        expect(screen.getByText(OVER_LIMIT_ERROR)).toBeInTheDocument()

        await user.paste('z')
        expect(screen.getByText(OVER_LIMIT_ERROR)).toBeInTheDocument()
    })
})

describe('CollaborativeResubmissionNoteSection placeholder and required rule (OTTER-762)', () => {
    it('renders no placeholder text', async () => {
        renderSingleUserSection()

        await screen.findByLabelText('Resubmission note')
        expect(screen.queryByText(/Summarize the modifications made to your initial request/)).not.toBeInTheDocument()
    })

    // Only a Resubmit click raises the required error; blurring an empty note must leave it clean.
    it('does not raise the required error when an empty note is blurred', async () => {
        const user = userEvent.setup()
        renderSingleUserSection()

        const editor = await screen.findByLabelText('Resubmission note')
        await user.click(editor)
        await user.click(screen.getByRole('button', { name: 'Elsewhere' }))

        expect(screen.queryByText(REQUIRED_NOTE_ERROR)).not.toBeInTheDocument()
        expect(editor).not.toHaveAttribute('aria-invalid', 'true')
    })

    // Focusing an empty Lexical root appends a paragraph, which the editor reports as a change.
    // Resubmit focuses the flagged note right after raising the error, so this is the path that
    // would otherwise wipe the error the moment it appears.
    it('keeps a required error when focus lands on the still-empty editor', async () => {
        const user = userEvent.setup()
        renderSingleUserSection({ initialError: REQUIRED_NOTE_ERROR })

        const editor = await screen.findByLabelText('Resubmission note')
        await user.click(editor)

        expect(screen.getByText(REQUIRED_NOTE_ERROR)).toBeInTheDocument()
    })

    it('clears a required error as soon as the researcher types', async () => {
        const user = userEvent.setup()
        renderSingleUserSection({ initialError: REQUIRED_NOTE_ERROR })
        expect(screen.getByText(REQUIRED_NOTE_ERROR)).toBeInTheDocument()

        const editor = await screen.findByLabelText('Resubmission note')
        await user.click(editor)
        await user.paste('Addressed the feedback.')

        await waitFor(() => expect(screen.queryByText(REQUIRED_NOTE_ERROR)).not.toBeInTheDocument())
    })
})

describe('CollaborativeResubmissionNoteSection in single-user mode', () => {
    const OVER_LIMIT_ERROR = overCharacterLimitError('Resubmission note', RESUBMIT_NOTE_MAX_CHARACTERS)

    it('renders the rich-text toolbar (OTTER-778)', async () => {
        renderSingleUserSection()
        await findEditor()
        expect(screen.getByRole('button', { name: 'Bold' })).toBeInTheDocument()
    })

    it('does not surface a validation error on first paint, before the user interacts', () => {
        renderSingleUserSection()
        expect(screen.queryByText(REQUIRED_NOTE_ERROR)).not.toBeInTheDocument()
        expect(screen.queryByText(/character limit/i)).not.toBeInTheDocument()
    })

    it('updates the character counter live as the user types', async () => {
        const user = userEvent.setup()
        renderSingleUserSection()
        await user.click(await findEditor())
        await user.paste('one two three')
        expect(await screen.findByText(`13/${RESUBMIT_NOTE_MAX_CHARACTERS}`)).toBeInTheDocument()
    })

    it('raises the required error on a Resubmit click and clears it once the researcher types', async () => {
        const user = userEvent.setup()
        renderSingleUserSection()

        await clickResubmit(user)
        expect(screen.getByText(REQUIRED_NOTE_ERROR)).toBeInTheDocument()

        await user.click(await findEditor())
        // Focusing the empty root is not an edit, so the error must survive it (OTTER-762).
        expect(screen.getByText(REQUIRED_NOTE_ERROR)).toBeInTheDocument()

        await user.paste('Addressed the feedback.')
        await waitFor(() => expect(screen.queryByText(REQUIRED_NOTE_ERROR)).not.toBeInTheDocument())
    })

    it('keeps the over-limit error after blur', async () => {
        const user = userEvent.setup()
        renderSingleUserSection()
        await user.click(await findEditor())
        await user.paste('x'.repeat(RESUBMIT_NOTE_MAX_CHARACTERS + 1))
        await blur(user)

        expect(await screen.findByText(OVER_LIMIT_ERROR)).toBeInTheDocument()
    })

    it('excludes whitespace at either end from validation', async () => {
        renderSingleUserSection({ initialNote: `  ${'x'.repeat(RESUBMIT_NOTE_MAX_CHARACTERS)}  ` })
        await findEditor()

        expect(screen.getByText(`${RESUBMIT_NOTE_MAX_CHARACTERS}/${RESUBMIT_NOTE_MAX_CHARACTERS}`)).toBeInTheDocument()
        expect(screen.queryByText(OVER_LIMIT_ERROR)).not.toBeInTheDocument()
    })

    // Drafts saved before the editor became rich text are plain strings.
    it('seeds the editor from a plain-text draft', async () => {
        renderSingleUserSection({ initialNote: 'a pre-existing draft note' })
        expect(await screen.findByText('a pre-existing draft note')).toBeInTheDocument()
    })

    it('renders "Saving…" while autosave is in flight', () => {
        renderSingleUserSection({ autosaveStatus: { isSaving: true, lastSavedAt: null } })
        expect(screen.getByTestId('autosave-status')).toHaveTextContent('Saving…')
    })

    it('renders the "All changes saved" label without a timestamp', () => {
        renderSingleUserSection()
        const status = screen.getByTestId('autosave-status')
        expect(status).toHaveTextContent('All changes saved')
        expect(status).not.toHaveTextContent(/\d/)
    })

    it('yields "All changes saved" to the error on a Resubmit click (OTTER-674)', async () => {
        const user = userEvent.setup()
        renderSingleUserSection()
        expect(screen.getByTestId('autosave-status')).toHaveTextContent('All changes saved')

        await clickResubmit(user)
        expect(screen.getByText(REQUIRED_NOTE_ERROR)).toBeInTheDocument()
        expect(screen.queryByTestId('autosave-status')).not.toBeInTheDocument()
    })

    // A live region inside the error node would fold "All changes saved" into the field's
    // description and re-read it on every refocus.
    it('keeps the live region out of the editor description (OTTER-675)', () => {
        renderSingleUserSection()
        const errorNode = document.getElementById(fieldErrorId('resubmissionNote'))
        expect(errorNode).toBeInTheDocument()
        expect(errorNode!.querySelector('[aria-live]')).toBeNull()
    })
})
