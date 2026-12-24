'use server'

import { ActionFailure, throwNotFound } from '@/lib/errors'
import { ActionSuccessType } from '@/lib/types'
import { markStudyOpened } from '@/server/db/mutations'
import { reviewingParticipant } from '@/server/fusion/review'
import { toRecord } from '@/lib/permissions'
import { Action, z } from './action'
import { fusionParticipants } from '@/server/db/fusion'
import { withStudyAccessSubject } from './study-subject'
import { fetchStudyQuery, findOrgIdBySlug } from '@/server/db/queries'
import { jsonArrayFrom } from 'kysely/helpers/postgres'
import type { StudyRole } from '@/lib/study-screen/state.types'

// The route's org names the side the visit was for (OTTER-1078). A slug that is neither org of the
// study stamps nothing: guessing a side would clear the wrong dot, while a lost stamp only leaves one.
function audienceForVisit(
    slugOrgId: string | undefined,
    { orgId, submittedByOrgId }: { orgId: string; submittedByOrgId: string },
): StudyRole | null {
    if (slugOrgId === orgId) return 'reviewer'
    if (slugOrgId === submittedByOrgId) return 'researcher'
    return null
}

// Recorded from the client on entering and leaving a study, not during its render: a render-time
// write would fire on link prefetch. Viewing is not a change, so Last updated is left alone.
export const markStudyOpenedAction = new Action('markStudyOpenedAction', { performsMutations: true })
    .params(z.object({ studyId: z.uuid(), orgSlug: z.string() }))
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('view', 'Study')
    .handler(async ({ params: { studyId, orgSlug }, session, db, orgId, submittedByOrgId }) => {
        const slugOrg = await findOrgIdBySlug(db, orgSlug, false)
        const audience =
            audienceForVisit(slugOrg?.orgId, { orgId, submittedByOrgId }) ??
            // Every Data Partner of a fusion study reviews it, not only the one it is filed under.
            ((await fusionParticipants(db, studyId)).some((org) => org.orgId === slugOrg?.orgId) ? 'reviewer' : null)
        if (!audience) return
        await markStudyOpened(db, { studyId, userId: session.user.id, audience })
    })

export const getStudyAction = new Action('getStudyAction')
    // orgSlug: the organization whose page this is, which decides who a fusion study is reviewed for.
    .params(z.object({ studyId: z.string(), orgSlug: z.string().optional() }))
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('view', 'Study')
    .handler(async ({ params: { studyId, orgSlug }, db, session }) => {
        const study = await fetchStudyQuery(db)
            .where('study.id', '=', studyId)
            .innerJoin('org', 'org.id', 'study.orgId')
            .innerJoin('org as submittingOrg', 'submittingOrg.id', 'study.submittedByOrgId')
            .select([
                'org.slug as orgSlug',
                'org.name as orgName',
                'submittingOrg.slug as submittedByOrgSlug',
                'submittingOrg.name as submittingLabName',
                'study.descriptionDocPath',
                'study.irbDocPath',
                'study.agreementDocPath',
                'study.language',
                'study.isFusion',
            ])
            // Every Data Partner of a fusion study, the destination first. Empty for an ordinary study.
            .select((eb) => [
                jsonArrayFrom(
                    eb
                        .selectFrom('fusionStudyOrg')
                        .innerJoin('org as participant', 'participant.id', 'fusionStudyOrg.orgId')
                        .select([
                            'participant.id as orgId',
                            'participant.slug',
                            'participant.name',
                            'fusionStudyOrg.role',
                        ])
                        .whereRef('fusionStudyOrg.studyId', '=', 'study.id')
                        .orderBy('fusionStudyOrg.role')
                        .orderBy('participant.name'),
                ).as('fusionParticipants'),
                // PROPOSAL decisions per Data Partner and round, for the "waiting on" notice.
                jsonArrayFrom(
                    eb
                        .selectFrom('fusionReviewDecision')
                        .select(['fusionReviewDecision.orgId', 'fusionReviewDecision.round'])
                        .whereRef('fusionReviewDecision.studyId', '=', 'study.id')
                        .where('fusionReviewDecision.stage', '=', 'PROPOSAL'),
                ).as('fusionProposalDecisions'),
            ])
            .executeTakeFirstOrThrow(throwNotFound('Study'))

        // The Data Partner this viewer reviews a fusion study for; null for anyone else.
        const reviewing = reviewingParticipant(study.fusionParticipants, session, orgSlug)
        // Whose code the review pages show: a source's own, else the study's. An SI admin is a member of
        // neither, so the page decides.
        const reviewed = reviewing ?? study.fusionParticipants.find((org) => org.slug === orgSlug)
        return {
            ...study,
            reviewingOrgId: reviewing?.orgId ?? null,
            reviewedSourceOrgId: reviewed?.role === 'source' ? reviewed.orgId : null,
        }
    })

export type SelectedStudy = ActionSuccessType<typeof getStudyAction>

export const ackAgreementsAction = new Action('ackAgreementsAction', { performsMutations: true })
    .params(z.object({ studyId: z.string(), role: z.enum(['researcher', 'reviewer']) }))
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('view', 'Study')
    .handler(async ({ orgId, submittedByOrgId, participatingOrgIds, params: { studyId, role }, db, session }) => {
        const userOrgIds = new Set(Object.values(session?.orgs ?? {}).map((org) => org.id))

        // Scoped to the rendered role: a user in both orgs would otherwise ack both columns at
        // once, silently consuming the reviewer's gate (OTTER-546).
        const requiredOrgId = role === 'reviewer' ? orgId : submittedByOrgId
        // SI admins review studies for orgs they do not belong to; the researcher path stays
        // membership-only.
        const canReviewStudy =
            role === 'reviewer' && session.can('review', toRecord('Study', { orgId, participatingOrgIds }))
        if (!userOrgIds.has(requiredOrgId) && !canReviewStudy) {
            throw new ActionFailure({ user: `not a member of the study ${role} org` })
        }

        const column = role === 'reviewer' ? 'reviewerAgreementsAckedAt' : 'researcherAgreementsAckedAt'
        await db
            .updateTable('study')
            .set({ [column]: new Date() })
            .where('id', '=', studyId)
            .where(column, 'is', null)
            .execute()
    })

export const softDeleteStudyAction = new Action('softDeleteStudyAction', { performsMutations: true })
    .params(z.object({ studyId: z.string() }))
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('delete', 'Study')
    .handler(async ({ db, params: { studyId }, session }) => {
        const study = await db
            .selectFrom('study')
            .select(['status', 'title', 'researcherId'])
            .where('id', '=', studyId)
            .where('deletedAt', 'is', null)
            .executeTakeFirstOrThrow(throwNotFound('study'))
        if (study.status !== 'DRAFT') {
            throw new ActionFailure({ study: 'only draft studies can be deleted' })
        }
        if (study.researcherId !== session.user.id) {
            throw new ActionFailure({ user: 'only the draft author can delete this proposal' })
        }
        await db.updateTable('study').set({ deletedAt: new Date() }).where('id', '=', studyId).execute()
        return { title: study.title }
    })
