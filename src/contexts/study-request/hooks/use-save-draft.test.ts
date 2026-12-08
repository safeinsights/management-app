import { notifications } from '@mantine/notifications'
import {
    act,
    createTestProposalDraft,
    createTestQueryWrapper,
    db,
    describe,
    expect,
    it,
    renderHook,
    waitFor,
    waitForPendingMutations,
} from '@/tests/unit.helpers'
import type { StudyProposalFormValues } from '../study-request-types'
import { useSaveDraft } from './use-save-draft'

const formValues = (overrides: Partial<StudyProposalFormValues> = {}): StudyProposalFormValues => ({
    title: 'A study',
    orgSlug: '',
    language: null,
    piName: '',
    description: '',
    stepIndex: 0,
    createdStudyId: null,
    ideMainFile: '',
    ideFiles: [],
    ...overrides,
})

describe('useSaveDraft', () => {
    it('reports a failed first save with its reason and a support reference', async () => {
        const { result } = renderHook(() => useSaveDraft({ studyId: null, submittingOrgSlug: 'lab' }), {
            wrapper: createTestQueryWrapper(),
        })

        act(() => result.current.saveDraft(formValues()))

        await waitFor(() => {
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({
                    'data-toast-kind': 'error',
                    title: 'Failed to save draft',
                    message: expect.stringMatching(
                        /^Data Partner is required to create a study\nReference: [a-f0-9]{32}$/,
                    ),
                }),
            )
        })
    })

    it('a double Continue creates one draft study', async () => {
        const { enclave, lab } = await createTestProposalDraft({ enclaveSlug: 'save-draft-double' })

        const { result } = renderHook(() => useSaveDraft({ studyId: null, submittingOrgSlug: lab.slug }), {
            wrapper: createTestQueryWrapper(),
        })
        const values = formValues({ title: 'Double continue', orgSlug: enclave.slug, language: 'R' })

        // No render between the two calls, as with both clicks of a double-click.
        await act(async () => {
            result.current.saveDraft(values)
            result.current.saveDraft(values)
        })
        await waitForPendingMutations()

        const drafts = await db
            .selectFrom('study')
            .select('id')
            .where('orgId', '=', enclave.id)
            .where('title', '=', 'Double continue')
            .execute()
        expect(drafts).toHaveLength(1)
    })
})
