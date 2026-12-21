import type { Json, StudyJobStatus, StudyStatus } from '@/database/types'
import type { CodeDecisionStatus, ExecutionStage } from '@/lib/study-job-status'

// Where the outputs review of a fusion study stands for the Data Partner looking at it. 'not-ready': its
// own side finished before the destination, so there are no outputs yet.
export type OutputsReviewTurn = 'not-ready' | 'waiting' | 'open' | 'decided'

export type StudyRole = 'researcher' | 'reviewer'

// statusChanges/jobs order is NOT significant: the projection selects the latest job by its stored
// round, then id, and treats each job's statuses as a set. createdAt is display-only.
export type RawJob = {
    id: string
    round: number
    currentStatus: StudyJobStatus
    statusChanges: ReadonlyArray<{ status: StudyJobStatus; createdAt?: Date | string }>
}

// Only the whole story in single-user mode: collaborative mode autosaves into Yjs and flushes
// rarely, so hasStep2CollabDoc carries the rest of the signal.
export type DraftStep2Fields = {
    piUserId: string | null
    datasets: string[] | null
    researchQuestions: Json | null
    projectSummary: Json | null
    impact: Json | null
    additionalNotes: Json | null
}

export type RawStudyState = {
    status: StudyStatus
    approvedAt: Date | null
    rejectedAt: Date | null
    researcherAgreementsAckedAt: Date | null
    reviewerAgreementsAckedAt: Date | null
    proposalResubmissionNoteDraft: string | null
    codeResubmissionNoteDraft: string | null
    // The draft reached Step 2 even if no flush ever wrote the DraftStep2Fields columns (OTTER-572).
    hasStep2CollabDoc: boolean
    jobs: ReadonlyArray<RawJob>
    // Absent or null for an ordinary study, whose one Data Partner never waits for another.
    outputsReviewTurn?: OutputsReviewTurn | null
} & DraftStep2Fields

// Job-phase facts describe the LATEST job only (highest round, then id).
export type StudyState = {
    status: StudyStatus
    isDraft: boolean
    // Draft-gated in projectStudyState, so false for every non-DRAFT status even though both
    // persistence layers keep their Step 2 traces past submission (OTTER-572).
    hasStep2Progress: boolean
    researcherAgreementsAcked: boolean
    reviewerAgreementsAcked: boolean
    // A job row exists. A draft that explored example data has one too, so this alone is not code.
    hasAnyJob: boolean
    // The job carries a code round: the proposal is approved, or code was submitted from it.
    hasCodeRound: boolean
    hasSubmittedCode: boolean
    codeDecision: CodeDecisionStatus | null
    codeAwaitingDecision: boolean
    isExecuting: boolean
    hasResults: boolean
    resultsApproved: boolean
    resultsRejected: boolean
    resultsErrored: boolean
    // Narrower than resultsErrored: false once a RUN-COMPLETE joins the error on one job. Rare but
    // reachable, since the results callback and PUT /api/job/[jobId] both accept JOB-ERRORED followed
    // by RUN-COMPLETE on the same job, and no round-closing status blocks either one.
    runErrored: boolean
    resultsDisplayStatus: 'RUN-COMPLETE' | 'FILES-APPROVED' | 'FILES-REJECTED' | 'JOB-ERRORED' | null
    // The research lab has opened the released outputs decision (a RESULTS-VIEWED row on the latest
    // job). The only pill fact the lifecycle statuses cannot carry (OTTER-698).
    resultsViewed: boolean
    outputsReviewTurn: OutputsReviewTurn
    // Furthest enclave stage the latest job reached, or null before packaging starts. Set-based like
    // every other fact: the status log is append-only, so the furthest stage present is the current one.
    executionStage: ExecutionStage | null
    // Edit code reopened the code after an outputs decision and nothing is submitted on the new round
    // yet. Read off the newest job, INITIATED included, so the dashboard row and /code agree (OTTER-1073).
    nextCodeRoundInDraft: boolean
    hasSavedEdits: boolean
    hasSavedCodeEdits: boolean
}

export type DashboardState = Omit<StudyState, 'hasSavedEdits' | 'hasSavedCodeEdits'>
