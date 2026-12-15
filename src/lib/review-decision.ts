import type { ReviewDecision, StudyStatus } from '@/database/types'
import type { CodeDecisionStatus } from '@/lib/study-job-status'

export type Decision = 'approve' | 'needs-clarification' | 'reject'
export type CodeDecision = Exclude<Decision, 'reject'>

export const PROPOSAL_DECISIONS: readonly Decision[] = ['approve', 'needs-clarification', 'reject']
export const CODE_DECISIONS: readonly CodeDecision[] = ['approve', 'needs-clarification']

const DECISION_TO_REVIEW: Record<Decision, ReviewDecision> = {
    approve: 'APPROVE',
    'needs-clarification': 'NEEDS-CLARIFICATION',
    reject: 'REJECT',
}

export function toReviewDecision(decision: Decision): ReviewDecision {
    return DECISION_TO_REVIEW[decision]
}

const REVIEW_DECISION_TO_STATUS: Record<ReviewDecision, StudyStatus> = {
    APPROVE: 'APPROVED',
    REJECT: 'REJECTED',
    'NEEDS-CLARIFICATION': 'CHANGE-REQUESTED',
}

// A decided proposal doesn't always carry a studyProposalComment row, so the feedback view
// synthesizes the decision from the status rather than rendering blank.
export const PROPOSAL_STATUS_TO_REVIEW_DECISION = Object.fromEntries(
    Object.entries(REVIEW_DECISION_TO_STATUS).map(([k, v]) => [v, k]),
) as Partial<Record<StudyStatus, ReviewDecision>>

// study.status holds the proposal decision only; code and results rounds live on the job (OTTER-973).
export const proposalReviewDecision = (study: { status: StudyStatus }): ReviewDecision | undefined =>
    PROPOSAL_STATUS_TO_REVIEW_DECISION[study.status]

export const DECISION_NOTICES = {
    submitted: { category: 'success', title: 'Decision submitted', message: '' },
    failed: { category: 'error', title: 'Decision could not be submitted', message: 'Your work is saved. Try again.' },
} as const

// Carried by the kick-out notice and the live peer-decision toast, so a submit that lost the race
// and also receives the winner's event is told once (as OUTPUTS_DECIDED_NOTIFICATION_ID, OTTER-726).
export const REVIEW_DECIDED_NOTIFICATION_ID = 'review-decision-closed'

// A code decision can be written without a code-review comment, so the feedback view synthesizes
// it from the job's CODE-* status rather than blanking out.
export const CODE_DECISION_TO_REVIEW_DECISION: Record<CodeDecisionStatus, ReviewDecision> = {
    'CODE-APPROVED': 'APPROVE',
    'CODE-CHANGES-REQUESTED': 'NEEDS-CLARIFICATION',
    'CODE-REJECTED': 'REJECT',
}
