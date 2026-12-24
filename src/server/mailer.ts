import { getStudyAndOrgDisplayInfo, studyDeciderIds, studyLabMemberIds } from '@/server/db/queries'
import { isFusionStudy } from '@/server/db/fusion'
import { findLegalDocument } from '@/server/db/legal-document'
import { fusionSourceOrgs } from '@/server/fusion/code'
import { APP_BASE_URL } from './config'
import { Routes } from '@/lib/routes'
import { formatInstantAsUtcDayLabel } from '@/lib/dates'
import { legalDocumentTypeLabels } from '@/schema/legal-document'
import { CLERK_ADMIN_ORG_SLUG } from '@/lib/types'
import logger from '@/lib/logger'
import { deliver, SI_AGREEMENTS_EMAIL } from './mailgun'
import { currentDb } from '@/server/request-context'

async function getOrgMembers(orgId: string) {
    return (
        currentDb()
            .selectFrom('user')
            .innerJoin('orgUser', 'user.id', 'orgUser.userId')
            .distinctOn('user.id')
            .select(['user.id', 'user.email', 'user.fullName'])
            .where('orgUser.orgId', '=', orgId)
            .where('user.email', 'is not', null)
            // Kysely doesn't narrow types from a where; keep this paired with the null filter above.
            .$narrowType<{ email: string }>()
            .execute()
    )
}

// SI admin is org_user.is_admin on the safe-insights org, the same row Clerk's metadata is built from.
async function getSiAdmins() {
    return currentDb()
        .selectFrom('user')
        .innerJoin('orgUser', 'user.id', 'orgUser.userId')
        .innerJoin('org', 'org.id', 'orgUser.orgId')
        .distinctOn('user.id')
        .select(['user.email'])
        .where('org.slug', '=', CLERK_ADMIN_ORG_SLUG)
        .where('orgUser.isAdmin', '=', true)
        .execute()
}

type StudyInfo = Awaited<ReturnType<typeof getStudyAndOrgDisplayInfo>>

function baseStudyVars(study: StudyInfo) {
    return {
        studyTitle: study.title,
        submittedBy: study.researcherFullName,
        submittedOn: formatInstantAsUtcDayLabel(study.submittedAt ?? study.createdAt),
        submittedTo: study.orgName,
        researchLab: study.labName,
        dataPartner: study.orgName,
    }
}

export const sendInviteEmail = async ({ emailTo, inviteId }: { inviteId: string; emailTo: string }) => {
    await deliver({
        to: emailTo,
        subject: 'Get started with SafeInsights',
        template: 'welcome email',
        vars: {
            inviteLink: `${APP_BASE_URL}${Routes.accountInvitation({ inviteId })}`,
        },
    })
}

// submittedAt stays at the first submission; each revision is recorded only by its resubmission note.
async function latestProposalSubmittedOn(studyId: string, study: StudyInfo) {
    const latest = await currentDb()
        .selectFrom('studyProposalComment')
        .select('createdAt')
        .where('studyId', '=', studyId)
        .where('entryType', '=', 'RESUBMISSION-NOTE')
        .orderBy('createdAt', 'desc')
        .executeTakeFirst()

    return formatInstantAsUtcDayLabel(latest?.createdAt ?? study.submittedAt ?? study.createdAt)
}

// actionURL is deliberately generic, so a template need not change when its button's destination does.
// /view shows the lab the screen for the study's current state, so the link stays correct if it is opened later.
async function labDecisionVars(studyId: string, study: StudyInfo) {
    return {
        ...baseStudyVars(study),
        submittedOn: await latestProposalSubmittedOn(studyId, study),
        actionURL: `${APP_BASE_URL}${Routes.studyView({ orgSlug: study.labSlug, studyId })}`,
    }
}

// Variables for emails to the Data Partner. /review is the reviewer's equivalent of /view.
async function dataPartnerReviewVars(studyId: string, study: StudyInfo) {
    return {
        ...baseStudyVars(study),
        submittedOn: await latestProposalSubmittedOn(studyId, study),
        actionURL: `${APP_BASE_URL}${Routes.studyReview({ orgSlug: study.orgSlug, studyId })}`,
    }
}

// People who have since left the Data Partner are still included.
// `memberOfOrgId` keeps the deciders of one Data Partner of a fusion study.
async function getStudyDeciders(
    studyId: string,
    { withCodeDeciders = false, memberOfOrgId }: { withCodeDeciders?: boolean; memberOfOrgId?: string } = {},
) {
    return currentDb()
        .selectFrom('user')
        .select(['email', 'fullName'])
        .where('id', 'in', studyDeciderIds(currentDb(), studyId, { withCodeDeciders, withOutputsDeciders: false }))
        .$if(memberOfOrgId !== undefined, (qb) =>
            qb.where((eb) =>
                eb('id', 'in', eb.selectFrom('orgUser').select('userId').where('orgId', '=', memberOfOrgId!)),
            ),
        )
        .where('email', 'is not', null)
        .$narrowType<{ email: string }>()
        .execute()
}

async function getStudyLabAudience(studyId: string, { withCodeSubmitters = false } = {}) {
    return currentDb()
        .selectFrom('user')
        .select(['email', 'fullName'])
        .where('id', 'in', studyLabMemberIds(currentDb(), studyId, { withCodeSubmitters }))
        .where('email', 'is not', null)
        .$narrowType<{ email: string }>()
        .execute()
}

type Recipient = { email: string; fullName: string }
type StudyMessage = { subject: string; template: string; vars: Record<string, unknown> }

// One send each rather than a Bcc, because the templates greet their reader by name.
async function deliverToEach(studyId: string, recipients: Recipient[], { vars, ...message }: StudyMessage) {
    if (recipients.length === 0) {
        logger.warn(`No recipients for ${message.template} email, studyId: ${studyId}`)
        return
    }

    await Promise.all(
        recipients.map((recipient) =>
            deliver({ ...message, to: recipient.email, vars: { ...vars, fullName: recipient.fullName } }),
        ),
    )
}

// Audience: the whole Data Partner org, Trigger: a lab submits a new or revised proposal.
export const sendStudyProposalEmails = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getOrgMembers(study.orgId), {
        subject: 'Proposal needs review',
        template: 'vb - new research proposal',
        vars: await dataPartnerReviewVars(studyId, study),
    })
}

// Audience: SafeInsights admins, Trigger: a proposal is submitted to a Data Partner. Only they can
// draw the agreement up, and the study sits behind the gate until one of them publishes it.
export const sendStudyAgreementPreparationEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    // A test study is exempt from the agreement, so there is nothing to prepare.
    if (study.isTestStudy) return

    // An agreement already under way needs no second ask. A draft counts: submitStudyCodeAction
    // reaches here too, and its gate only passes once one is acknowledged.
    if (await findLegalDocument(currentDb(), { type: 'SLA', studyId })) return

    const admins = await getSiAdmins()
    const emails = admins.map((admin) => admin.email).filter((email) => email)

    if (emails.length === 0) {
        logger.warn(`No SafeInsights admins to prepare a study agreement, studyId: ${studyId}`)
        return
    }

    // See OTTER-651: never put multiple recipient addresses in "To".
    await deliver({
        to: SI_AGREEMENTS_EMAIL,
        bcc: emails.join(', '),
        subject: `New ${legalDocumentTypeLabels.SLA} Required`,
        template: 'vb - sla notice',
        vars: {
            ...baseStudyVars(study),
            actionURL: `${APP_BASE_URL}${Routes.studyReview({ orgSlug: study.orgSlug, studyId })}`,
        },
    })
}

// Audience: the proposal's deciders, Trigger: a lab submits new or revised code.
export const sendStudyCodeSubmittedEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyDeciders(studyId), {
        subject: 'Code needs review',
        template: 'vb - new code submission',
        vars: await dataPartnerReviewVars(studyId, study),
    })
}

// Audience: research lab, Trigger: a Data Partner approves the proposal.
export const sendStudyProposalApprovedEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyLabAudience(studyId), {
        subject: 'Proposal approved',
        template: 'vb - research proposal approved',
        vars: await labDecisionVars(studyId, study),
    })
}

// Audience: research lab, Trigger: a Data Partner declines the proposal.
export const sendStudyProposalRejectedEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyLabAudience(studyId), {
        subject: 'Proposal declined',
        template: 'vb - research proposal rejected',
        vars: await labDecisionVars(studyId, study),
    })
}

// Audience: research lab, Trigger: a Data Partner requests changes to the proposal.
export const sendStudyProposalNeedsRevisionEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyLabAudience(studyId), {
        subject: 'Proposal needs revision',
        template: 'vb - research proposal needs revision',
        vars: await labDecisionVars(studyId, study),
    })
}

// Audience: the Data Partner's deciders on the proposal or code, Trigger: a run completes with outputs
// to review, unless the job has already errored. The sources of a fusion study review later.
export const sendDataPartnerOutputsNeedReviewEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)
    const memberOfOrgId = (await isFusionStudy(currentDb(), studyId)) ? study.orgId : undefined

    await deliverOutputsNeedReview(studyId, study, memberOfOrgId)
}

// Audience: the deciders of each source of a fusion study, Trigger: the destination approves sharing the outputs.
export const sendFusionSourcesOutputsNeedReviewEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)
    for (const { orgId, slug, name } of await fusionSourceOrgs(currentDb(), studyId)) {
        await deliverOutputsNeedReview(studyId, { ...study, orgId, orgSlug: slug, orgName: name }, orgId)
    }
}

async function deliverOutputsNeedReview(studyId: string, study: StudyInfo, memberOfOrgId?: string) {
    await deliverToEach(studyId, await getStudyDeciders(studyId, { withCodeDeciders: true, memberOfOrgId }), {
        subject: 'Outputs need review',
        template: 'vb - dp - outputs need review',
        vars: await dataPartnerReviewVars(studyId, study),
    })
}

// Audience: research lab, including anyone who submitted a version of the code, Trigger: a Data
// Partner approves the code.
export const sendStudyCodeApprovedEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyLabAudience(studyId, { withCodeSubmitters: true }), {
        subject: 'Study code approved',
        template: 'vb - code approved',
        vars: await labDecisionVars(studyId, study),
    })
}

// Audience: research lab, including anyone who submitted a version of the code, Trigger: a Data
// Partner requests changes to the code.
export const sendStudyCodeNeedsRevisionEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyLabAudience(studyId, { withCodeSubmitters: true }), {
        subject: 'Code needs revision',
        template: 'vb - code needs revision',
        vars: await labDecisionVars(studyId, study),
    })
}

// Audience: the Data Partner's deciders on the proposal or code, Trigger: the job records JOB-ERRORED.
export const sendDataPartnerCodeErroredEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyDeciders(studyId, { withCodeDeciders: true }), {
        subject: 'Code errored',
        template: 'vb - dp - code errored',
        vars: await dataPartnerReviewVars(studyId, study),
    })
}

// Audience: research lab, including anyone who submitted a version of the code, Trigger: a Data
// Partner submits their decision on an errored run's outputs.
export const sendLabCodeErroredEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyLabAudience(studyId, { withCodeSubmitters: true }), {
        subject: 'Code errored',
        template: 'vb - rl - code errored',
        vars: await labDecisionVars(studyId, study),
    })
}

// Audience: research lab, including anyone who submitted a version of the code, Trigger: a Data
// Partner submits their decision on a completed run's outputs.
export const sendLabOutputsNeedReviewEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyLabAudience(studyId, { withCodeSubmitters: true }), {
        subject: 'Outputs need review',
        template: 'vb - rl - outputs need review',
        vars: await labDecisionVars(studyId, study),
    })
}

// Audience: research lab, Trigger: SI admin publishes a signed Study Agreement.
export const sendStudyAgreementReadyEmail = async (studyId: string) => {
    const study = await getStudyAndOrgDisplayInfo(studyId)

    await deliverToEach(studyId, await getStudyLabAudience(studyId), {
        subject: `Acknowledge ${legalDocumentTypeLabels.SLA}`,
        template: 'vb - sla ready for acknowledgment',
        vars: {
            ...baseStudyVars(study),
            actionURL: `${APP_BASE_URL}${Routes.studyView({ orgSlug: study.labSlug, studyId })}`,
        },
    })
}
