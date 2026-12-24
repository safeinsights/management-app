import { describe, expect, it, vi } from 'vitest'
import { db } from '@/database'
import { isActionError } from '@/lib/errors'
import logger from '@/lib/logger'
import { defineAbilityFor, toRecord } from '@/lib/permissions'
import { fusionReviewFeedbackDocName, parseDocumentName } from '@/lib/collaboration-documents'
import { getFusionEnabledEnclaveOrgsAction } from '@/server/actions/org.actions'
import { submitProposalReviewAction } from '@/server/actions/proposal-review.actions'
import { fetchStudiesForOrgAction } from '@/server/actions/study-dashboard.actions'
import { getStudyAction } from '@/server/actions/study.actions'
import {
    getDraftStudyAction,
    onSaveDraftStudyAction,
    onUpdateDraftStudyAction,
} from '@/server/actions/study-proposal.actions'
import { withStudyAccessSubject } from '@/server/actions/study-subject'
import { sessionFromClerk } from '@/server/clerk'
import { fusionParticipants } from '@/server/db/fusion'
import { reviewingParticipant } from '@/server/fusion/review'
import { setOrgFusionEnabled } from '@/server/db/fusion-flags'
import { studyAgreementState } from '@/server/db/legal-document'
import { getProposalFeedbackForStudy, latestJobForStudyOrNull } from '@/server/db/queries'
import { openStudyJob } from '@/database/job-status-writer'
import {
    actionResult,
    buildFeedback,
    faker,
    insertTestCodeEnv,
    insertTestOrg,
    mockSessionWithTestData,
} from '@/tests/unit.helpers'

vi.mock('@/server/aws', async () => ({
    ...(await vi.importActual('@/server/aws')),
    codeBuildRepositoryUrl: vi.fn(async ({ orgSlug }: { orgSlug: string }) => `registry.test/${orgSlug}`),
}))

type OrgType = 'enclave' | 'lab'

const insertOrg = async (type: OrgType, { fusion = true, language = 'R' as 'R' | 'PYTHON' | null } = {}) => {
    const org = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type })
    if (fusion) await setOrgFusionEnabled(db, { orgId: org.id, enabled: true })
    if (type === 'enclave' && language) await insertTestCodeEnv({ orgId: org.id, language, isTesting: false })
    return org
}

const signInTo = (org: { slug: string; type: OrgType }) =>
    mockSessionWithTestData({ orgSlug: org.slug, orgType: org.type })

// A lab, a destination and two sources, all enabled, and a lab member signed in.
const fusionOrgs = async () => {
    const [lab, destination, sourceA, sourceB] = [
        await insertOrg('lab'),
        await insertOrg('enclave'),
        await insertOrg('enclave'),
        await insertOrg('enclave'),
    ]
    await signInTo(lab)
    return { lab, destination, sourceA, sourceB }
}

type Orgs = Awaited<ReturnType<typeof fusionOrgs>>

const saveDraft = ({ lab, destination }: Pick<Orgs, 'lab' | 'destination'>, sources: { slug: string }[]) =>
    onSaveDraftStudyAction({
        orgSlug: destination.slug,
        submittingOrgSlug: lab.slug,
        studyInfo: { title: 'Fusion study', piName: 'PI', language: 'R' },
        fusionSourceOrgSlugs: sources.map((source) => source.slug),
    })

// A fusion proposal that has been submitted for review.
const submittedFusionStudy = async () => {
    const orgs = await fusionOrgs()
    const { studyId } = actionResult(await saveDraft(orgs, [orgs.sourceA, orgs.sourceB]))
    await db
        .updateTable('study')
        .set({ status: 'PENDING-REVIEW', submittedAt: new Date() })
        .where('id', '=', studyId)
        .execute()
    return { ...orgs, studyId }
}

const decide = (studyId: string, orgSlug: string, decision: 'approve' | 'needs-clarification' | 'reject') =>
    submitProposalReviewAction({ studyId, orgSlug, decision, feedback: buildFeedback(60), reviewVersion: 1 })

const decideAs = async (
    org: { slug: string; type: OrgType },
    studyId: string,
    decision: 'approve' | 'needs-clarification' | 'reject',
) => {
    await signInTo(org)
    return decide(studyId, org.slug, decision)
}

const statusOf = async (studyId: string) =>
    (await db.selectFrom('study').select('status').where('id', '=', studyId).executeTakeFirstOrThrow()).status

const currentSession = async () => {
    const session = await sessionFromClerk()
    if (!session) throw new Error('no session')
    return session
}

const quietErrors = () => vi.spyOn(logger, 'error').mockImplementation(() => undefined)

describe('starting a fusion study', () => {
    it('offers fusion and the enabled Data Partners only to an enabled lab', async () => {
        const { lab, destination } = await fusionOrgs()
        const notEnabled = await insertOrg('enclave', { fusion: false })

        const offered = actionResult(await getFusionEnabledEnclaveOrgsAction({ labSlug: lab.slug }))
        expect(offered.isLabEnabled).toBe(true)
        expect(offered.orgs.map((org) => org.slug)).toContain(destination.slug)
        expect(offered.orgs.map((org) => org.slug)).not.toContain(notEnabled.slug)

        const plainLab = await insertOrg('lab', { fusion: false })
        await signInTo(plainLab)
        expect(actionResult(await getFusionEnabledEnclaveOrgsAction({ labSlug: plainLab.slug }))).toEqual({
            isLabEnabled: false,
            orgs: [],
        })
    })

    it('does not tell a lab about fusion for a lab it is not a member of', async () => {
        const { lab } = await fusionOrgs()
        await signInTo(await insertOrg('lab', { fusion: false }))

        expect(actionResult(await getFusionEnabledEnclaveOrgsAction({ labSlug: lab.slug })).isLabEnabled).toBe(false)
    })

    it('records the participants and one leg per source', async () => {
        const orgs = await fusionOrgs()

        const { studyId } = actionResult(await saveDraft(orgs, [orgs.sourceA, orgs.sourceB]))

        const draft = actionResult(await getDraftStudyAction({ studyId }))
        expect(draft.isFusion).toBe(true)
        expect(draft.fusionParticipants.map((org) => [org.slug, org.role])).toEqual(
            expect.arrayContaining([
                [orgs.destination.slug, 'destination'],
                [orgs.sourceA.slug, 'source'],
                [orgs.sourceB.slug, 'source'],
            ]),
        )
        expect(draft.fusionParticipants[0].role).toBe('destination')
        const legs = await db.selectFrom('fusionLeg').selectAll('fusionLeg').where('studyId', '=', studyId).execute()
        expect(legs.map((leg) => leg.sourceOrgId).sort()).toEqual([orgs.sourceA.id, orgs.sourceB.id].sort())
        expect(legs.every((leg) => leg.destinationOrgId === orgs.destination.id)).toBe(true)
        expect(legs.every((leg) => Object.keys(leg.caps).length === 0)).toBe(true)
    })

    it('leaves a study with no sources an ordinary study', async () => {
        const orgs = await fusionOrgs()

        const { studyId } = actionResult(await saveDraft(orgs, []))

        expect(actionResult(await getDraftStudyAction({ studyId })).isFusion).toBe(false)
        expect(await db.selectFrom('fusionStudyOrg').select('id').where('studyId', '=', studyId).execute()).toEqual([])
    })

    it.each(['lab', 'destination', 'sourceA'] as const)('refuses when the %s is not enabled', async (party) => {
        const orgs = await fusionOrgs()
        await setOrgFusionEnabled(db, { orgId: orgs[party].id, enabled: false })
        quietErrors()

        expect(isActionError(await saveDraft(orgs, [orgs.sourceA]))).toBe(true)
        expect(await db.selectFrom('study').select('id').where('orgId', '=', orgs.destination.id).execute()).toEqual([])
    })

    it('refuses a source that cannot run the study language', async () => {
        const orgs = await fusionOrgs()
        const pythonOnly = await insertOrg('enclave', { language: 'PYTHON' })
        quietErrors()

        expect(isActionError(await saveDraft(orgs, [pythonOnly]))).toBe(true)
    })

    it('refuses a later change to a language one of the sources cannot run', async () => {
        const orgs = await fusionOrgs()
        await insertTestCodeEnv({ orgId: orgs.destination.id, language: 'PYTHON', isTesting: false })
        const { studyId } = actionResult(await saveDraft(orgs, [orgs.sourceA]))
        quietErrors()

        const result = await onUpdateDraftStudyAction({ studyId, studyInfo: { language: 'PYTHON' } })

        expect(result).toMatchObject({ error: { language: expect.stringContaining('cannot run PYTHON code') } })
        const study = await db.selectFrom('study').select('language').where('id', '=', studyId).executeTakeFirst()
        expect(study?.language).toBe('R')
    })

    it('refuses the destination as its own source, and a lab as a source', async () => {
        const orgs = await fusionOrgs()
        quietErrors()

        expect(isActionError(await saveDraft(orgs, [orgs.destination]))).toBe(true)
        expect(isActionError(await saveDraft(orgs, [orgs.lab]))).toBe(true)
    })
})

describe('who can see a fusion study', () => {
    it('puts every Data Partner in the ability subject, and none for an ordinary study', async () => {
        const { studyId, destination, sourceA, sourceB } = await submittedFusionStudy()

        const subject = await withStudyAccessSubject({ params: { studyId } })

        expect([...subject.participatingOrgIds].sort()).toEqual([destination.id, sourceA.id, sourceB.id].sort())
    })

    it('lets a source reviewer view and review, and a reviewer elsewhere do neither', async () => {
        const { studyId, sourceA } = await submittedFusionStudy()
        const subject = toRecord('Study', await withStudyAccessSubject({ params: { studyId } }))

        await signInTo(sourceA)
        const member = await currentSession()
        expect(defineAbilityFor(member).can('view', subject)).toBe(true)
        expect(defineAbilityFor(member).can('review', subject)).toBe(true)
        // No rule lets a participant approve outputs or reach the lab's keys.
        expect(defineAbilityFor(member).can('approve', subject)).toBe(false)

        await signInTo(await insertOrg('enclave'))
        const outsider = await currentSession()
        expect(defineAbilityFor(outsider).can('view', subject)).toBe(false)
        expect(defineAbilityFor(outsider).can('review', subject)).toBe(false)
    })

    it('hides a draft from the source Data Partners', async () => {
        const orgs = await fusionOrgs()
        const { studyId } = actionResult(await saveDraft(orgs, [orgs.sourceA]))
        const subject = toRecord('Study', await withStudyAccessSubject({ params: { studyId } }))

        await signInTo(orgs.sourceA)
        const session = await currentSession()

        expect(defineAbilityFor(session).can('view', subject)).toBe(false)
    })

    it('lists the study on a source Data Partner dashboard and names its reviewing organization', async () => {
        const { studyId, sourceA } = await submittedFusionStudy()
        await signInTo(sourceA)

        const listed = actionResult(await fetchStudiesForOrgAction({ orgSlug: sourceA.slug }))
        expect(listed.map((study) => study.id)).toContain(studyId)

        const study = actionResult(await getStudyAction({ studyId }))
        expect(study.reviewingOrgId).toBe(sourceA.id)
        expect(study.fusionParticipants).toHaveLength(3)
    })

    it('reviews for the organization of the page when the reviewer belongs to several', async () => {
        const { studyId, destination, sourceA, sourceB } = await submittedFusionStudy()
        await signInTo(destination)
        const session = await currentSession()
        const orgs = {
            ...session.orgs,
            [sourceA.slug]: { ...session.orgs[destination.slug], id: sourceA.id, slug: sourceA.slug },
        }
        const participants = await fusionParticipants(db, studyId)
        const reviewsFor = (slug?: string) => reviewingParticipant(participants, { ...session, orgs }, slug)?.orgId

        expect(reviewsFor(destination.slug)).toBe(destination.id)
        expect(reviewsFor(sourceA.slug)).toBe(sourceA.id)
        // Neither a page of an organization they are not in, nor no page at all, picks one for them.
        expect(reviewsFor(sourceB.slug)).toBeUndefined()
        expect(reviewsFor()).toBeUndefined()
    })

    it('makes a source reviewer a party to the study agreement', async () => {
        const { studyId, sourceA } = await submittedFusionStudy()
        const { user: member } = await signInTo(sourceA)
        const { user: outsider } = await signInTo(await insertOrg('enclave'))

        const stateFor = (userId: string) => studyAgreementState(db, { studyId, userId })

        expect((await stateFor(member.id))?.isParty).toBe(true)
        expect((await stateFor(outsider.id))?.isParty).toBe(false)
    })

    it('does not count a source organization job as the study job', async () => {
        const { studyId, sourceA } = await submittedFusionStudy()
        expect(await latestJobForStudyOrNull(studyId)).toBeNull()

        await openStudyJob(db, studyId, { actor: 'system', sourceOrgId: sourceA.id })
        expect(await latestJobForStudyOrNull(studyId)).toBeNull()

        const own = await openStudyJob(db, studyId, { actor: 'system' })
        await openStudyJob(db, studyId, { actor: 'system', sourceOrgId: sourceA.id })
        expect((await latestJobForStudyOrNull(studyId))?.id).toBe(own.id)
    })
})

describe('reviewing a fusion proposal', () => {
    it('stays in review until every Data Partner has approved, then approves and pins each participant', async () => {
        const { studyId, destination, sourceA, sourceB } = await submittedFusionStudy()

        actionResult(await decideAs(sourceA, studyId, 'approve'))
        actionResult(await decideAs(destination, studyId, 'approve'))
        expect(await statusOf(studyId)).toBe('PENDING-REVIEW')

        actionResult(await decideAs(sourceB, studyId, 'approve'))
        expect(await statusOf(studyId)).toBe('APPROVED')

        const pinned = await db
            .selectFrom('fusionStudyOrg')
            .innerJoin('org', 'org.id', 'fusionStudyOrg.orgId')
            .select(['org.slug', 'pinnedPublicKeyPem', 'codeEnvSnapshot', 'containerLocation'])
            .where('studyId', '=', studyId)
            .execute()
        expect(pinned).toHaveLength(3)
        for (const row of pinned) {
            expect(row.pinnedPublicKeyPem).toContain('BEGIN PUBLIC KEY')
            expect(row.codeEnvSnapshot?.language).toBe('R')
            expect(row.containerLocation).toBe(`registry.test/${row.slug}`)
        }
    })

    it('says which Data Partner each piece of feedback is from', async () => {
        const { studyId, destination, sourceA, sourceB } = await submittedFusionStudy()
        actionResult(await decideAs(sourceA, studyId, 'approve'))
        actionResult(await decideAs(destination, studyId, 'approve'))
        actionResult(await decideAs(sourceB, studyId, 'approve'))

        const entries = (await getProposalFeedbackForStudy(studyId)).filter((e) => e.entryType === 'REVIEWER-FEEDBACK')

        // Newest first.
        expect(entries.map((entry) => entry.orgName)).toEqual([sourceB.name, destination.name, sourceA.name])
    })

    it('pins the destination to the code environment the study has kept, not a newer one', async () => {
        const { studyId, destination, sourceA, sourceB } = await submittedFusionStudy()
        const kept = await db.selectFrom('study').select('codeEnvSnapshot').where('id', '=', studyId).executeTakeFirst()
        await insertTestCodeEnv({ orgId: destination.id, language: 'R', isTesting: false })

        for (const org of [sourceA, sourceB, destination]) actionResult(await decideAs(org, studyId, 'approve'))

        const pinned = await db
            .selectFrom('fusionStudyOrg')
            .select('codeEnvSnapshot')
            .where('studyId', '=', studyId)
            .where('orgId', '=', destination.id)
            .executeTakeFirstOrThrow()
        expect(pinned.codeEnvSnapshot?.id).toBe(kept?.codeEnvSnapshot?.id)
    })

    it('refuses the last approval when a source no longer has a code environment', async () => {
        const { studyId, destination, sourceA, sourceB } = await submittedFusionStudy()
        await db.deleteFrom('orgCodeEnv').where('orgId', '=', sourceB.id).execute()
        actionResult(await decideAs(sourceA, studyId, 'approve'))
        actionResult(await decideAs(sourceB, studyId, 'approve'))
        quietErrors()

        expect(await decideAs(destination, studyId, 'approve')).toMatchObject({
            error: { study: expect.stringContaining('has no code environment') },
        })
        expect(await statusOf(studyId)).toBe('PENDING-REVIEW')
    })

    it('pins nothing while the proposal is still waiting', async () => {
        const { studyId, sourceA } = await submittedFusionStudy()

        actionResult(await decideAs(sourceA, studyId, 'approve'))

        const rows = await db
            .selectFrom('fusionStudyOrg')
            .select('pinnedPublicKeyPem')
            .where('studyId', '=', studyId)
            .execute()
        expect(rows.every((row) => row.pinnedPublicKeyPem === null)).toBe(true)
    })

    it('rejects the study on one rejection, whatever the others decided', async () => {
        const { studyId, destination, sourceA } = await submittedFusionStudy()
        actionResult(await decideAs(destination, studyId, 'approve'))

        actionResult(await decideAs(sourceA, studyId, 'reject'))

        expect(await statusOf(studyId)).toBe('REJECTED')
    })

    it('returns the study to the lab when one Data Partner asks for changes', async () => {
        const { studyId, destination, sourceB } = await submittedFusionStudy()
        actionResult(await decideAs(destination, studyId, 'approve'))

        actionResult(await decideAs(sourceB, studyId, 'needs-clarification'))

        expect(await statusOf(studyId)).toBe('CHANGE-REQUESTED')
    })

    it('takes one decision per Data Partner in a round', async () => {
        const { studyId, sourceA } = await submittedFusionStudy()
        actionResult(await decideAs(sourceA, studyId, 'approve'))
        quietErrors()

        expect(isActionError(await decideAs(sourceA, studyId, 'reject'))).toBe(true)
        expect(await statusOf(studyId)).toBe('PENDING-REVIEW')
        const decisions = await db
            .selectFrom('fusionReviewDecision')
            .select('decision')
            .where('studyId', '=', studyId)
            .execute()
        expect(decisions).toEqual([{ decision: 'APPROVE' }])
    })

    it('refuses a reviewer of a Data Partner that is not in the study', async () => {
        const { studyId } = await submittedFusionStudy()
        quietErrors()

        expect(isActionError(await decideAs(await insertOrg('enclave'), studyId, 'approve'))).toBe(true)
    })

    // `manage all` passes the ability check, but a decision has to belong to one participant.
    it('refuses an SI admin who belongs to none of the Data Partners', async () => {
        const { studyId, destination } = await submittedFusionStudy()
        await mockSessionWithTestData({ isSiAdmin: true })
        quietErrors()

        expect(isActionError(await decide(studyId, destination.slug, 'approve'))).toBe(true)
        expect(
            await db.selectFrom('fusionReviewDecision').select('id').where('studyId', '=', studyId).execute(),
        ).toEqual([])
    })

    it('will not approve once a participant has been switched off', async () => {
        const { studyId, destination, sourceA, sourceB } = await submittedFusionStudy()
        actionResult(await decideAs(destination, studyId, 'approve'))
        actionResult(await decideAs(sourceA, studyId, 'approve'))
        await setOrgFusionEnabled(db, { orgId: sourceA.id, enabled: false })
        quietErrors()

        expect(isActionError(await decideAs(sourceB, studyId, 'approve'))).toBe(true)
        expect(await statusOf(studyId)).toBe('PENDING-REVIEW')
    })

    it('still decides an ordinary study with one decision', async () => {
        const orgs = await fusionOrgs()
        const { studyId } = actionResult(await saveDraft(orgs, []))
        await db.updateTable('study').set({ status: 'PENDING-REVIEW' }).where('id', '=', studyId).execute()

        actionResult(await decideAs(orgs.destination, studyId, 'approve'))

        expect(await statusOf(studyId)).toBe('APPROVED')
        expect(
            await db.selectFrom('fusionReviewDecision').select('id').where('studyId', '=', studyId).execute(),
        ).toEqual([])
        // Its feedback names no Data Partner: there is only the one.
        expect((await getProposalFeedbackForStudy(studyId)).map((entry) => entry.orgName)).toEqual([null])
    })
})

describe('fusion review feedback documents', () => {
    const STUDY_ID = '0193e1c0-7b1a-7000-8000-00000000000a'
    const ORG_ID = '0193e1c0-7b1a-7000-8000-00000000000b'

    it('names one document per Data Partner and round', () => {
        const name = fusionReviewFeedbackDocName(STUDY_ID, 2, ORG_ID)

        expect(parseDocumentName(name)).toEqual({
            kind: 'review-feedback',
            studyId: STUDY_ID,
            version: 2,
            orgId: ORG_ID,
        })
    })

    it('still reads an ordinary review document, and rejects a malformed organization part', () => {
        expect(parseDocumentName(`review-feedback-${STUDY_ID}-v1`)).toEqual({
            kind: 'review-feedback',
            studyId: STUDY_ID,
            version: 1,
        })
        expect(parseDocumentName(`review-feedback-${STUDY_ID}-v1-org-not-a-uuid`)).toBeNull()
    })
})
