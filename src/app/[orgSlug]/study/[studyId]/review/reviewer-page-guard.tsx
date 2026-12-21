import type React from 'react'
import type { Route } from 'next'
import { AccessDeniedAlert, AlertNotFound } from '@/components/errors'
import { isActionError } from '@/lib/errors'
import { toRecord } from '@/lib/permissions'
import { Routes } from '@/lib/routes'
import { isSubmittedStudy, type Submitted } from '@/schema/study'
import { getStudyAction, type SelectedStudy } from '@/server/actions/study.actions'
import { sessionFromClerk } from '@/server/clerk'
import { redirect } from 'next/navigation'

type ReviewerPageGuardResult =
    | { ok: true; study: Submitted<SelectedStudy>; orgSlug: string; studyId: string }
    | { ok: false; render: React.ReactNode }

// Shared by the review pages so a non-reviewer hitting any of them is handled identically. `route` is the
// calling page's own. redirect() throws, so the researcher case never returns.
export async function reviewerPageGuard(
    orgSlug: string,
    studyId: string,
    route: (params: { orgSlug: string; studyId: string }) => Route,
): Promise<ReviewerPageGuardResult> {
    const notFound = <AlertNotFound title="Study was not found" message="No such study exists" />

    const session = await sessionFromClerk()
    if (!session) return { ok: false, render: <AccessDeniedAlert /> }

    const study = await getStudyAction({ studyId, orgSlug })
    if (isActionError(study) || !study) return { ok: false, render: notFound }

    // Gated on the review ability, not org membership, so an SI admin can review any org's study.
    // A fusion study is also reviewed by its other Data Partners.
    const participatingOrgIds = study.fusionParticipants.map((org) => org.orgId)
    const canReview = session.can('review', toRecord('Study', { orgId: study.orgId, participatingOrgIds }))
    if (!canReview) {
        if (session.can('view', toRecord('Study', { submittedByOrgId: study.submittedByOrgId }))) {
            redirect(Routes.studyView({ orgSlug: study.submittedByOrgSlug, studyId }))
        }
        return { ok: false, render: <AccessDeniedAlert /> }
    }

    // A visit clears the unread dot of the org in the URL, so this side's pages need its slug (OTTER-1078).
    // Every Data Partner of a fusion study reviews it on its own pages, since a decision belongs to one of them.
    const reviewingSlugs = [study.orgSlug, ...study.fusionParticipants.map((org) => org.slug)]
    if (!reviewingSlugs.includes(orgSlug)) redirect(route({ orgSlug: study.orgSlug, studyId }))

    if (!isSubmittedStudy(study)) return { ok: false, render: notFound }

    return { ok: true, study, orgSlug, studyId }
}
