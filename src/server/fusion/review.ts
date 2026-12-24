import { sql } from 'kysely'
import type { DBExecutor } from '@/database'
import type { ReviewDecision } from '@/database/types'
import { ActionFailure } from '@/lib/errors'
import type { UserSession } from '@/lib/types'
import { fusionParticipants } from '@/server/db/fusion'
import { fusionEnabledOrgIds } from '@/server/db/fusion-flags'

export type FusionProposalOutcome = 'approved' | 'rejected' | 'changes-requested' | 'waiting'

// The participant a reviewer acts for: the page's organization, since one reviewer can belong to
// several Data Partners of a study. Off those pages only a sole membership is unambiguous.
export function reviewingParticipant<T extends { orgId: string; slug: string }>(
    participants: T[],
    session: UserSession | null | undefined,
    orgSlug?: string,
): T | undefined {
    const memberOf = new Set(Object.values(session?.orgs ?? {}).map((org) => org.id))
    const candidates = participants.filter((participant) => memberOf.has(participant.orgId))
    return (
        candidates.find((participant) => participant.slug === orgSlug) ??
        (candidates.length === 1 ? candidates[0] : undefined)
    )
}

// The organization a reviewer decides for. Membership is checked here and not left to the ability:
// an SI admin's `manage all` passes every rule, and a decision has to belong to one participant.
export async function decidingOrgFor(
    db: DBExecutor,
    { studyId, session, orgSlug }: { studyId: string; session: UserSession; orgSlug: string },
) {
    const org = reviewingParticipant(await fusionParticipants(db, studyId), session, orgSlug)
    if (!org) {
        throw new ActionFailure({ study: 'can only be reviewed by a member of one of its Data Partners.' })
    }
    return org
}

type ProposalDecision = {
    studyId: string
    orgId: string
    userId: string
    round: number
    decision: ReviewDecision
    body: string
}

// One decision per organization per round. The caller holds the study row lock, so two
// organizations deciding at once are counted one after the other.
export async function recordFusionProposalDecision(
    db: DBExecutor,
    { studyId, orgId, userId, round, decision, body }: ProposalDecision,
): Promise<FusionProposalOutcome> {
    const earlier = await db
        .selectFrom('fusionReviewDecision')
        .select('id')
        .where('studyId', '=', studyId)
        .where('orgId', '=', orgId)
        .where('stage', '=', 'PROPOSAL')
        .where('round', '=', round)
        .executeTakeFirst()
    if (earlier) throw new ActionFailure({ study: 'has already been reviewed by your organization.' })

    await db
        .insertInto('fusionReviewDecision')
        .values({ studyId, orgId, stage: 'PROPOSAL', round, decision, body, decidedByUserId: userId })
        .execute()

    if (decision === 'REJECT') return 'rejected'
    if (decision === 'NEEDS-CLARIFICATION') return 'changes-requested'

    const undecided = await db
        .selectFrom('fusionStudyOrg')
        .select('fusionStudyOrg.orgId')
        .where('fusionStudyOrg.studyId', '=', studyId)
        .where((eb) =>
            eb.not(
                eb.exists(
                    eb
                        .selectFrom('fusionReviewDecision')
                        .select('fusionReviewDecision.id')
                        .whereRef('fusionReviewDecision.orgId', '=', 'fusionStudyOrg.orgId')
                        .where('fusionReviewDecision.studyId', '=', studyId)
                        .where('fusionReviewDecision.stage', '=', 'PROPOSAL')
                        .where('fusionReviewDecision.round', '=', round)
                        .where('fusionReviewDecision.decision', '=', 'APPROVE'),
                ),
            ),
        )
        .execute()
    return undecided.length === 0 ? 'approved' : 'waiting'
}

// Which participants have decided in this round, for the reviewer's screen.
export const fusionProposalDecisions = (db: DBExecutor, { studyId, round }: { studyId: string; round: number }) =>
    db
        .selectFrom('fusionReviewDecision')
        .select(['orgId', 'decision', 'decidedAt'])
        .where('studyId', '=', studyId)
        .where('stage', '=', 'PROPOSAL')
        .where('round', '=', round)
        .execute()

// An organization switched off since the proposal was written must not be carried into an approved study.
export async function assertFusionStillEnabled(db: DBExecutor, studyId: string, action = 'approved') {
    const study = await db
        .selectFrom('study')
        .select('submittedByOrgId')
        .where('id', '=', studyId)
        .executeTakeFirstOrThrow()
    const parties = [study.submittedByOrgId, ...(await fusionParticipants(db, studyId)).map((p) => p.orgId)]
    const enabled = await fusionEnabledOrgIds(db, parties)
    if (enabled.length !== parties.length) {
        throw new ActionFailure({
            study: `cannot be ${action}: fusion is no longer available for one of its organizations.`,
        })
    }
}

// What an approved fusion study runs with, frozen at approval: each participant's key as it is now,
// and the code environment for the study's language. A later edit by a Data Partner changes neither.
export async function pinFusionParticipants(
    db: DBExecutor,
    { studyId, containerLocationFor }: { studyId: string; containerLocationFor: (orgSlug: string) => Promise<string> },
) {
    const study = await db
        .selectFrom('study')
        .select(['language', 'codeEnvSnapshot'])
        .where('id', '=', studyId)
        .executeTakeFirstOrThrow()
    for (const participant of await fusionParticipants(db, studyId)) {
        const org = await db
            .selectFrom('org')
            .select(sql<string | null>`org.settings->>'publicKey'`.as('publicKey'))
            .where('id', '=', participant.orgId)
            .executeTakeFirstOrThrow()
        const codeEnv = await db
            .selectFrom('orgCodeEnv')
            .select(['id', 'language', 'url', 'settings', 'commandLines'])
            .where('orgId', '=', participant.orgId)
            .where('language', '=', study.language)
            .where('isTesting', '=', false)
            .orderBy('createdAt', 'desc')
            .limit(1)
            .executeTakeFirst()
        // The destination runs the study's own code, which was written and checked against the copy the
        // study has kept since its language was chosen.
        const ownSnapshot = participant.role === 'destination' ? study.codeEnvSnapshot : null
        const codeEnvSnapshot = ownSnapshot ?? codeEnv ?? null
        if (!codeEnvSnapshot) {
            throw new ActionFailure({
                study: `cannot be approved: ${participant.name} has no code environment for its language.`,
            })
        }
        await db
            .updateTable('fusionStudyOrg')
            .set({
                pinnedPublicKeyPem: org.publicKey ?? null,
                codeEnvSnapshot,
                containerLocation: await containerLocationFor(participant.slug),
            })
            .where('studyId', '=', studyId)
            .where('orgId', '=', participant.orgId)
            .execute()
    }
}
