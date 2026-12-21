import type { Metadata } from 'next'
import { Routes } from '@/lib/routes'
import { getStudyAction } from '@/server/actions/study.actions'
import { StudyProposal } from '../../request/proposal'
import { researcherPageGuard } from '../researcher-page-guard'

export const metadata: Metadata = { title: 'Set up study' }

export default async function StudyEditPage(props: { params: Promise<{ studyId: string; orgSlug: string }> }) {
    const { studyId, orgSlug } = await props.params

    // getStudyAction rather than a query of our own: it carries the `view Study` ability check and
    // filters soft-deleted rows.
    const guard = await researcherPageGuard(await getStudyAction({ studyId }), orgSlug, studyId, Routes.studyEdit)
    if (!guard.ok) return guard.render
    const { study } = guard

    // A DRAFT is the editable wizard, a submitted study the same page as a read-only record
    // (OTTER-764). Revisitable either way, so it never self-redirects to resume on Step 2.
    return (
        <StudyProposal
            studyId={studyId}
            draftData={{
                id: studyId,
                title: study.title ?? '',
                piName: study.piName,
                language: study.language,
                status: study.status,
                orgSlug: study.orgSlug,
                orgName: study.orgName,
                fusionSourceNames: study.fusionParticipants
                    .filter((org) => org.role === 'source')
                    .map((org) => org.name),
                submittingLabName: study.submittingLabName,
                descriptionDocPath: study.descriptionDocPath,
                irbDocPath: study.irbDocPath,
                agreementDocPath: study.agreementDocPath,
            }}
        />
    )
}
