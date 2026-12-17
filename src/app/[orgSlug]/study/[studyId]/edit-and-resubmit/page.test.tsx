// OTTER-497: reachable by any member of the submitting lab, closed to everyone outside it.
import { type ReactElement } from 'react'
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { redirect } from 'next/navigation'
import { Routes } from '@/lib/routes'
import {
    insertTestOrg,
    insertTestStudyJobData,
    insertTestUser,
    mockClerkSession,
    mockDataPartnerSessionWithLabStudy,
    mockDualRoleSessionWithTestData,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
} from '@/tests/unit.helpers'
import StudyEditAndResubmitRoute from './page'
import { EditResubmitForm } from './form'

const mockRedirect = vi.mocked(redirect)

beforeEach(() => {
    mockRedirect.mockImplementation(() => {
        throw new Error('NEXT_REDIRECT')
    })
})

// The route is a server component, so its output is inspected as a tree rather than rendered:
// EditResubmitProvider > EditResubmitForm.
const formProps = (page: ReactElement) => {
    const form = (page.props as { children: ReactElement }).children
    expect(form.type).toBe(EditResubmitForm)
    return form.props as Parameters<typeof EditResubmitForm>[0]
}

describe('StudyEditAndResubmitRoute', () => {
    // The Researcher row's guidance and Update profile link act on the viewer's own profile, so
    // only the study's creator may see them (OTTER-762).
    it('marks the original researcher as the draft creator and hands the form the stored title', async () => {
        const { org, user: researcher } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: researcher.id,
            studyStatus: 'CHANGE-REQUESTED',
            title: 'Stored on Step 1',
        })

        const page = await StudyEditAndResubmitRoute({
            params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }),
        })

        const props = formProps(page as ReactElement)
        expect(props.isDraftCreator).toBe(true)
        expect(props.studyTitle).toBe('Stored on Step 1')
    })

    it('does not mark a same-lab teammate as the draft creator', async () => {
        const { org, user: ownerA } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: ownerA.id,
            studyStatus: 'CHANGE-REQUESTED',
        })

        const { user: teammate } = await insertTestUser({ org })
        mockClerkSession({
            userId: teammate.id,
            clerkUserId: teammate.clerkId,
            email: teammate.email ?? undefined,
            orgSlug: org.slug,
            orgId: org.id,
            orgType: 'lab',
        })

        const page = await StudyEditAndResubmitRoute({
            params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }),
        })

        expect(formProps(page as ReactElement).isDraftCreator).toBe(false)
    })

    it('renders for a same-lab member who is not the original researcher', async () => {
        const { org, user: ownerA } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: ownerA.id,
            studyStatus: 'CHANGE-REQUESTED',
        })

        const { user: teammate } = await insertTestUser({ org })
        mockClerkSession({
            userId: teammate.id,
            clerkUserId: teammate.clerkId,
            email: teammate.email ?? undefined,
            orgSlug: org.slug,
            orgId: org.id,
            orgType: 'lab',
        })

        const page = await StudyEditAndResubmitRoute({
            params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }),
        })

        expect(page).toBeDefined()
    })

    it('shows the not-found message to a user outside the submitting lab', async () => {
        const { org: labA, user: ownerA } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({
            org: labA,
            researcherId: ownerA.id,
            studyStatus: 'CHANGE-REQUESTED',
        })

        await mockSessionWithTestData({ orgType: 'lab' })

        const page = await StudyEditAndResubmitRoute({
            params: Promise.resolve({ orgSlug: labA.slug, studyId: study.id }),
        })
        renderWithProviders(page!)

        expect(screen.getByText('No such study exists')).toBeInTheDocument()
    })

    // The guard passes an SI admin on `manage all`, so the membership check after it is what refuses them.
    it('returns notFound for an SI admin outside the submitting lab', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        const enclave = await insertTestOrg({ slug: `enclave-${crypto.randomUUID().slice(0, 8)}`, type: 'enclave' })
        const lab = await insertTestOrg({ slug: `lab-${crypto.randomUUID().slice(0, 8)}`, type: 'lab' })
        const { study } = await insertTestStudyJobData({
            org: enclave,
            submittedByOrg: lab,
            studyStatus: 'CHANGE-REQUESTED',
        })

        const page = await StudyEditAndResubmitRoute({
            params: Promise.resolve({ orgSlug: lab.slug, studyId: study.id }),
        })

        expect(page).toBeUndefined()
        expect(mockRedirect).not.toHaveBeenCalled()
    })

    it('sends a Data Partner member to the review page', async () => {
        const { enclave, study } = await mockDataPartnerSessionWithLabStudy({ studyStatus: 'CHANGE-REQUESTED' })

        await expect(
            StudyEditAndResubmitRoute({ params: Promise.resolve({ orgSlug: enclave.slug, studyId: study.id }) }),
        ).rejects.toThrow('NEXT_REDIRECT')

        expect(mockRedirect).toHaveBeenCalledWith(Routes.studyReview({ orgSlug: enclave.slug, studyId: study.id }))
    })

    // Keeping the Data Partner's slug would clear that side's unread dot from a lab page (OTTER-1078).
    it("moves a dual-role user to the lab's slug", async () => {
        const { user, labOrg, enclaveOrg } = await mockDualRoleSessionWithTestData()
        const { study } = await insertTestStudyJobData({
            org: enclaveOrg,
            submittedByOrg: labOrg,
            researcherId: user.id,
            studyStatus: 'CHANGE-REQUESTED',
        })

        await expect(
            StudyEditAndResubmitRoute({ params: Promise.resolve({ orgSlug: enclaveOrg.slug, studyId: study.id }) }),
        ).rejects.toThrow('NEXT_REDIRECT')

        expect(mockRedirect).toHaveBeenCalledWith(
            Routes.studyEditAndResubmit({ orgSlug: labOrg.slug, studyId: study.id }),
        )
    })
})
