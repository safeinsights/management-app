import { showToast } from '@/components/toast-notifications'
import { captureException } from '@sentry/nextjs'
import { SUBMIT_BUTTON_ID } from '@/app/[orgSlug]/study/[studyId]/proposal/field-ids'

export const SUBMIT_SUCCESS_TITLE = 'Proposal submitted'
export const SUBMIT_FAILURE_TITLE = 'Proposal could not be submitted'
export const CODE_SUBMIT_SUCCESS_TITLE = 'Code submitted'
export const CODE_SUBMIT_FAILURE_TITLE = 'Code could not be submitted'
export const SUBMIT_FAILURE_MESSAGE = 'Your work is saved. Try again.'
// Replaces SUBMIT_FAILURE_MESSAGE when the recovery save also fails: this path must never claim
// the user's work is safe when it is not.
export const SUBMIT_FAILURE_UNSAVED_MESSAGE = 'We could not save your work. Keep this tab open and try again.'
export const IDE_CHANGES_MISSING_TITLE = 'Some IDE changes may not be in this submission'
export const IDE_CHANGES_MISSING_MESSAGE =
    'The IDE did not send its latest changes in time. Check the submitted files before the review.'

// Submit does not wait longer than a few seconds for the IDE, so a researcher whose IDE did not sync
// learns that the submitted files can be older than the IDE's.
export function showIdeChangesMissing() {
    showToast({ category: 'warning', title: IDE_CHANGES_MISSING_TITLE, message: IDE_CHANGES_MISSING_MESSAGE })
}

interface SubmissionFailureOptions {
    title?: string
    buttonId?: string
}

// Shared by Submit (Step 2), Resubmit (Edit proposal) and Resubmit code. A failed submission writes
// nothing and single-user mode has no Yjs autosave behind it, so the flushes are awaited before the
// toast and decide which message is truthful.
export async function reportSubmissionFailure(
    error: unknown,
    flushes: Promise<boolean>[],
    { title = SUBMIT_FAILURE_TITLE, buttonId = SUBMIT_BUTTON_ID }: SubmissionFailureOptions = {},
) {
    // Not reportError: that appends a Sentry reference id to the message, and this copy is
    // specified exactly.
    captureException(error)

    const saved = await Promise.all(flushes)
    showToast({
        category: 'error',
        title,
        message: saved.every(Boolean) ? SUBMIT_FAILURE_MESSAGE : SUBMIT_FAILURE_UNSAVED_MESSAGE,
    })

    document.getElementById(buttonId)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}
