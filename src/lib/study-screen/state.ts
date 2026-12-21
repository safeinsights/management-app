import type { StudyJobStatus } from '@/database/types'
import type { CodeDecisionStatus } from '@/lib/study-job-status'
import {
    furthestStage,
    latestSubmittedJobHasLiveCodeDecision,
    STUDY_CODE_RUNNING_JOB_STATUSES,
    STUDY_RESULTS_JOB_STATUSES,
} from '@/lib/study-job-status'
import { draftHasStep2Progress } from '@/lib/studies'
import type { ResearcherScreenId, ScreenId } from './screens'
import type { OutputsReviewTurn, RawJob, RawStudyState, StudyState } from './state.types'

const has = (job: RawJob | undefined, statuses: readonly StudyJobStatus[]): boolean =>
    !!job && job.statusChanges.some((c) => statuses.includes(c.status))

// Fixed priority, NOT array order.
const RESULTS_PRIORITY: StudyState['resultsDisplayStatus'][] = [
    'FILES-APPROVED',
    'FILES-REJECTED',
    'JOB-ERRORED',
    'RUN-COMPLETE',
]

// APPROVED is permanent and wins if several ever coexist on the job.
const CODE_DECISION_PRIORITY: CodeDecisionStatus[] = ['CODE-APPROVED', 'CODE-REJECTED', 'CODE-CHANGES-REQUESTED']

// Highest round, then newest id: the order of latestJobQuery.
const newestJob = (jobs: ReadonlyArray<RawJob>): RawJob | undefined =>
    jobs.length === 0
        ? undefined
        : jobs.reduce((a, b) => (b.round > a.round || (b.round === a.round && b.id > a.id) ? b : a))

// Exported so consumers read a display fact from the SAME job the projection decided on.
export function latestJob(jobs: ReadonlyArray<RawJob>): RawJob | undefined {
    // The rule of latestJobQuery({ submitted: true }): submitted jobs win so a baseline-only INITIATED
    // job cannot mask the code decision, then the highest round, then the newest id.
    const submitted = jobs.filter((j) => j.currentStatus !== 'INITIATED')
    return newestJob(submitted.length > 0 ? submitted : jobs)
}

// Only openStudyJob numbers a job past round 1 while it is INITIATED, and it does so only after a FILES-*
// decision closed the round before it; a change request raises the round of the job it was made on.
const isNextCodeRoundInDraft = (jobs: ReadonlyArray<RawJob>): boolean => {
    const newest = newestJob(jobs)
    return !!newest && newest.currentStatus === 'INITIATED' && newest.round > 1
}

// A source of a fusion study can finish first. Its run is still going until the destination has outputs.
const withoutEarlyCompletion = (job: RawJob | undefined, turn: OutputsReviewTurn): RawJob | undefined =>
    job && turn === 'not-ready'
        ? { ...job, statusChanges: job.statusChanges.filter((change) => change.status !== 'RUN-COMPLETE') }
        : job

export function projectStudyState(raw: RawStudyState): StudyState {
    const outputsReviewTurn = raw.outputsReviewTurn ?? 'open'
    const job = withoutEarlyCompletion(latestJob(raw.jobs), outputsReviewTurn)
    const jobStatuses = new Set<StudyJobStatus>(job?.statusChanges.map((c) => c.status) ?? [])

    const hasLiveDecision = latestSubmittedJobHasLiveCodeDecision(job?.statusChanges ?? [])
    const codeDecision = hasLiveDecision ? (CODE_DECISION_PRIORITY.find((d) => jobStatuses.has(d)) ?? null) : null
    const hasSubmittedCode = jobStatuses.has('CODE-SUBMITTED')
    const codeAwaitingDecision = hasSubmittedCode && codeDecision === null
    const hasResults = has(job, STUDY_RESULTS_JOB_STATUSES)
    const resultsApproved = jobStatuses.has('FILES-APPROVED')
    const resultsRejected = jobStatuses.has('FILES-REJECTED')
    const resultsErrored = jobStatuses.has('JOB-ERRORED')
    const runErrored = resultsErrored && !jobStatuses.has('RUN-COMPLETE')
    const resultsDisplayStatus = RESULTS_PRIORITY.find((r) => r && jobStatuses.has(r)) ?? null

    // Status changes are append-only, so a finished job keeps its JOB-RUNNING row; gating on
    // results stops isExecuting meaning "ever ran".
    const erroredAwaitingDecision = awaitingFilesDecisionOnError({
        resultsErrored,
        resultsApproved,
        resultsRejected,
    })
    const isExecuting = has(job, STUDY_CODE_RUNNING_JOB_STATUSES) && (!hasResults || erroredAwaitingDecision)
    const executionStage = furthestStage(jobStatuses)

    // Neither persistence layer clears itself on submit, so a submitted study would otherwise
    // report Step 2 progress it can no longer resume.
    const isDraft = raw.status === 'DRAFT'
    const hasAnyJob = raw.jobs.length > 0

    return {
        status: raw.status,
        isDraft,
        // A job on a draft means the researcher launched the IDE from Explore example data, on Step 2.
        hasStep2Progress: isDraft && (draftHasStep2Progress(raw) || raw.hasStep2CollabDoc || hasAnyJob),
        researcherAgreementsAcked: !!raw.researcherAgreementsAckedAt,
        reviewerAgreementsAcked: !!raw.reviewerAgreementsAckedAt,
        hasAnyJob,
        hasCodeRound: hasAnyJob && (raw.status === 'APPROVED' || hasSubmittedCode),
        hasSubmittedCode,
        codeDecision,
        codeAwaitingDecision,
        isExecuting,
        hasResults,
        resultsApproved,
        resultsRejected,
        resultsErrored,
        runErrored,
        resultsDisplayStatus,
        outputsReviewTurn,
        resultsViewed: jobStatuses.has('RESULTS-VIEWED'),
        executionStage,
        nextCodeRoundInDraft: isNextCodeRoundInDraft(raw.jobs),
        hasSavedEdits: !!raw.proposalResubmissionNoteDraft,
        hasSavedCodeEdits: !!raw.codeResubmissionNoteDraft,
    }
}

// Single source of truth so the reviewer table (errored triage) and researcher table (hide the
// error until decided) cannot drift (OTTER-598).
export const awaitingFilesDecisionOnError = (
    s: Pick<StudyState, 'resultsErrored' | 'resultsApproved' | 'resultsRejected'>,
): boolean => s.resultsErrored && !s.resultsApproved && !s.resultsRejected

// The reviewer has released a decision on the outputs, whatever it was. The projected form of
// hasOutputsDecision (@/lib/study-job-status), for the rule tables that read StudyState.
export const isOutputsDecided = (s: Pick<StudyState, 'resultsApproved' | 'resultsRejected'>): boolean =>
    s.resultsApproved || s.resultsRejected

// A run awaits its outputs decision, and the next one to decide is another Data Partner of a fusion study.
export const isOutputsReviewElsewhere = (
    s: Pick<StudyState, 'hasResults' | 'resultsApproved' | 'resultsRejected' | 'outputsReviewTurn'>,
): boolean => s.hasResults && !isOutputsDecided(s) && s.outputsReviewTurn !== 'open'

// Shared by the rule table and the screen's render guard so the two cannot drift (OTTER-695/697).
export const isFeedbackOnlyOutcome = (s: Pick<StudyState, 'resultsRejected'>): boolean => s.resultsRejected

// The two screens CodeDecisionScreen serves, and the decision each of them displays. The rule table
// already chose between the pair, so this reads that answer back instead of re-deriving it at the
// call site, where a second derivation would be free to disagree with the page that resolved
// (OTTER-673).
//
// Execution needs no case of its own: 'outputs-pending' outranks 'code-approved' for an executing
// study, and /view/code does not consider that screen, so 'code-approved' matches on the approval
// alone. null for any other screen, so the route 404s rather than invent a decision the table never
// made.
export type CodeDecisionScreenId = Extract<ResearcherScreenId, 'code-approved' | 'code-feedback'>

export const codeDecisionForScreen = (
    screen: ScreenId,
    s: Pick<StudyState, 'codeDecision'>,
): { screen: CodeDecisionScreenId; status: CodeDecisionStatus } | null => {
    if (screen === 'code-approved') return { screen, status: 'CODE-APPROVED' }
    if (screen === 'code-feedback' && s.codeDecision !== null) return { screen, status: s.codeDecision }
    return null
}

// Shared by the rule table and the screen's render guard so routing and rendering cannot
// disagree (OTTER-696).
export const isErroredOutputsSharedOutcome = (s: Pick<StudyState, 'resultsErrored' | 'resultsApproved'>): boolean =>
    s.resultsErrored && s.resultsApproved

// OTTER-688: a clean run whose outputs the reviewer shared along with their feedback (FILES-APPROVED
// without JOB-ERRORED). Same contract as the two predicates above: the researcher rule table and the
// screen's render guard both read it, so routing and rendering cannot disagree.
//
// Both negative clauses keep this DISJOINT from its siblings, so no rule's position in the table
// decides a screen. !resultsErrored yields the errored share to isErroredOutputsSharedOutcome, whose
// page explains a failed run. !resultsRejected matters for a job carrying BOTH FILES-* rows —
// unreachable via submitOutputsDecisionAction, which refuses a second decision, but writable by the
// QA status route and the legacy approve/reject actions. Advertising shared outputs for a state that
// also carries a rejection would overstate it; the conservative feedback-only page keeps it instead.
export const isOutputsSharedOutcome = (
    s: Pick<StudyState, 'resultsApproved' | 'resultsRejected' | 'resultsErrored'>,
): boolean => s.resultsApproved && !s.resultsRejected && !s.resultsErrored

// OTTER-785: a clean run whose outputs the reviewer has not decided on yet. Same contract as the
// predicates above: the rule table and the screen's render guard both read it, so routing and
// rendering cannot disagree.
export const isAwaitingOutputsReviewOutcome = (
    s: Pick<StudyState, 'hasResults' | 'resultsApproved' | 'resultsRejected' | 'resultsErrored'>,
): boolean => s.hasResults && !s.resultsApproved && !s.resultsRejected && !s.resultsErrored
