import { describe, expect, it } from 'vitest'
import type { DashboardState } from './state.types'
import { resolveDashboardAction } from './resolve'
import { studyState } from './state.fixture'
import { Routes } from '@/lib/routes'

// DashboardState is StudyState minus the facts the dashboard query doesn't fetch, so the shared
// fixture satisfies it.
const dstate = (overrides: Partial<DashboardState>): DashboardState => studyState(overrides)

const ctx = { orgSlug: 'lab', studyId: '01900000-0000-7000-8000-000000000001' }

describe('resolveDashboardAction (researcher)', () => {
    it('draft → delete-draft + /edit', () => {
        const a = resolveDashboardAction('researcher', dstate({ isDraft: true }), ctx)
        expect(a.secondaryAction).toBe('delete-draft')
        expect(a.href).toContain('/edit')
    })
    it('draft with Step 2 progress → delete-draft + /proposal (resume on Step 2)', () => {
        const a = resolveDashboardAction('researcher', dstate({ isDraft: true, hasStep2Progress: true }), ctx)
        expect(a.secondaryAction).toBe('delete-draft')
        expect(a.href).toContain('/proposal')
        expect(a.href).not.toContain('/edit')
    })
    it('APPROVED with a baseline job, no code submitted → /code', () => {
        const a = resolveDashboardAction(
            'researcher',
            dstate({
                status: 'APPROVED',
                isDraft: false,
                hasAnyJob: true,
                hasCodeRound: true,
                hasSubmittedCode: false,
            }),
            ctx,
        )
        expect(a.href).toContain('/code')
    })
    it('APPROVED, a later round in draft after the outputs decision → /resubmit (OTTER-1073)', () => {
        const a = resolveDashboardAction(
            'researcher',
            dstate({
                status: 'APPROVED',
                isDraft: false,
                hasAnyJob: true,
                hasCodeRound: true,
                hasSubmittedCode: false,
                nextCodeRoundInDraft: true,
            }),
            ctx,
        )
        expect(a.href).toBe(Routes.studyResubmit(ctx))
        expect(a.secondaryAction).toBeUndefined()
    })
    it('job activity with code submitted → /view', () => {
        const a = resolveDashboardAction(
            'researcher',
            dstate({ status: 'APPROVED', isDraft: false, hasAnyJob: true, hasCodeRound: true, hasSubmittedCode: true }),
            ctx,
        )
        expect(a.href).toContain('/view')
    })
    it('APPROVED, agreements acked, no job → /code', () => {
        const a = resolveDashboardAction(
            'researcher',
            dstate({ status: 'APPROVED', isDraft: false, hasAnyJob: false, researcherAgreementsAcked: true }),
            ctx,
        )
        expect(a.href).toContain('/code')
    })
    // Must fall through to /submitted: they are not sent to /code before acking.
    it('APPROVED, agreements NOT acked, no job → /submitted', () => {
        const a = resolveDashboardAction(
            'researcher',
            dstate({ status: 'APPROVED', isDraft: false, hasAnyJob: false, researcherAgreementsAcked: false }),
            ctx,
        )
        expect(a.href).toContain('/submitted')
    })
    // A code rejection that ended the study left it REJECTED, with the code it rejected.
    it('REJECTED with submitted code → /view', () => {
        const a = resolveDashboardAction(
            'researcher',
            dstate({ status: 'REJECTED', isDraft: false, hasAnyJob: true, hasCodeRound: true, hasSubmittedCode: true }),
            ctx,
        )
        expect(a.href).toBe(Routes.studyView(ctx))
    })

    // A draft that explored example data keeps its job through review, so only approval sends it on.
    it.each(['PENDING-REVIEW', 'CHANGE-REQUESTED', 'REJECTED'] as const)(
        '%s with a job from exploring example data → /submitted',
        (status) => {
            const a = resolveDashboardAction('researcher', dstate({ status, isDraft: false, hasAnyJob: true }), ctx)
            expect(a.href).toBe(Routes.studySubmitted(ctx))
        },
    )
    it('PENDING-REVIEW, no job → /submitted', () => {
        const a = resolveDashboardAction(
            'researcher',
            dstate({ status: 'PENDING-REVIEW', isDraft: false, hasAnyJob: false }),
            ctx,
        )
        expect(a.href).toContain('/submitted')
    })
    it('CHANGE-REQUESTED, no job → /submitted', () => {
        const a = resolveDashboardAction(
            'researcher',
            dstate({ status: 'CHANGE-REQUESTED', isDraft: false, hasAnyJob: false }),
            ctx,
        )
        expect(a.href).toContain('/submitted')
    })
})
