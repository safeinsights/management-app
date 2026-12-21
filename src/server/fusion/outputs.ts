import type { DBExecutor } from '@/database'
import type { ReviewDecision } from '@/database/types'
import { outputsReviewFeedbackDocName } from '@/lib/collaboration-documents'
import { ActionFailure } from '@/lib/errors'
import { joinLexicalSections } from '@/lib/lexical'
import { fusionOutputsDecisions, type FusionOutputsDecision } from '@/server/db/fusion-outputs'
import { transitionJob } from '@/server/job-transitions'
import { currentSides, fusionMayMove } from './runs'

const DECISION_LABELS: Partial<Record<ReviewDecision, string>> = {
    APPROVE: 'approved sharing the outputs',
    'NEEDS-CLARIFICATION': 'did not approve sharing the outputs',
}

// The lab reads one decision per run, so the feedback of every Data Partner that decided is in it.
const combinedFeedback = (partners: FusionOutputsDecision[]) =>
    joinLexicalSections(
        partners
            .filter((partner) => partner.decision !== null)
            .map(({ name, decision, body }) => ({ title: `${name} ${DECISION_LABELS[decision!] ?? ''}`, body })),
    )

function assertMayDecide(partners: FusionOutputsDecision[], orgId: string) {
    const own = partners.find((partner) => partner.orgId === orgId)
    const destination = partners.find((partner) => partner.role === 'destination')
    if (own?.decision) throw new ActionFailure({ study: 'outputs have already been reviewed by your organization' })
    if (partners.some((partner) => partner.decision && partner.decision !== 'APPROVE')) {
        throw new ActionFailure({ study: 'another Data Partner has already decided not to share these outputs' })
    }
    if (own?.role === 'source' && !destination?.decision) {
        throw new ActionFailure({ study: `outputs must be reviewed by ${destination?.name} first` })
    }
}

type OutputsDecisionInput = {
    studyId: string
    studyJobId: string
    orgId: string
    userId: string
    round: number
    decision: ReviewDecision
    body: string
}

// Records one Data Partner's decision. The round closes on the first that withholds the outputs or the
// last that approves; until then `feedback` is null. The caller holds the study row lock.
export async function recordFusionOutputsDecision(
    trx: DBExecutor,
    { studyId, studyJobId, orgId, userId, round, decision, body }: OutputsDecisionInput,
) {
    assertMayDecide(await fusionOutputsDecisions(trx, studyJobId), orgId)
    await trx
        .insertInto('fusionReviewDecision')
        .values({ studyId, studyJobId, orgId, stage: 'OUTPUTS', round, decision, body, decidedByUserId: userId })
        .execute()

    const partners = await fusionOutputsDecisions(trx, studyJobId)
    const isFinal = decision !== 'APPROVE' || partners.every((partner) => partner.decision === 'APPROVE')
    return {
        feedback: isFinal ? combinedFeedback(partners) : null,
        // The destination goes first, and its approval opens the review to the sources.
        isFirst: partners.find((partner) => partner.orgId === orgId)?.role === 'destination',
    }
}

// Each Data Partner reviews on its own page and drafts in a document named after its own job.
export async function outputsReviewJobIds(db: DBExecutor, studyId: string, orgId?: string) {
    const sides = await currentSides(db, studyId)
    return sides.flatMap((side) => (side.job && (!orgId || side.orgId === orgId) ? [side.job.id] : []))
}

export const deleteOutputsFeedbackDrafts = (trx: DBExecutor, jobIds: string[]) =>
    trx.deleteFrom('yjsDocument').where('name', 'in', jobIds.map(outputsReviewFeedbackDocName)).execute()

// The sources have no outputs of their own, so their jobs close with the destination's. Otherwise the
// next code round would reuse, and overwrite, a job that has already run.
export async function closeSourceJobs(
    trx: DBExecutor,
    { studyId, userId, status }: { studyId: string; userId: string; status: 'FILES-APPROVED' | 'FILES-REJECTED' },
) {
    for (const { role, job } of await currentSides(trx, studyId)) {
        if (role !== 'source' || !job || !fusionMayMove(job.currentStatus, status)) continue
        await transitionJob(trx, job.id, status, { actor: 'fusion', userId, publish: false })
    }
}
