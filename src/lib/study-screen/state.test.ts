import { describe, expect, it } from 'vitest'
import { rawJob } from '@/tests/unit/job-histories'
import type { RawStudyState } from './state.types'
import {
    codeDecisionForScreen,
    isErroredOutputsSharedOutcome,
    isFeedbackOnlyOutcome,
    isOutputsSharedOutcome,
    latestJob,
    projectStudyState,
} from './state'
import { resolveResearcherCodeScreen, resolveScreen } from './resolve'

const job = rawJob

const raw = (overrides: Partial<RawStudyState> = {}): RawStudyState => ({
    status: 'DRAFT',
    approvedAt: null,
    rejectedAt: null,
    researcherAgreementsAckedAt: null,
    reviewerAgreementsAckedAt: null,
    proposalResubmissionNoteDraft: null,
    codeResubmissionNoteDraft: null,
    piUserId: null,
    datasets: null,
    researchQuestions: null,
    projectSummary: null,
    impact: null,
    additionalNotes: null,
    hasStep2CollabDoc: false,
    jobs: [],
    ...overrides,
})

// Ids break ties between jobs on the same round.
const ID1 = '019000000000-0000-0000-0000-000000000001'
const ID2 = '019000000000-0000-0000-0000-000000000002'

describe('projectStudyState', () => {
    it('empty study (no jobs) → all job/results facts false, draft true', () => {
        const s = projectStudyState(raw({ status: 'DRAFT' }))
        expect(s.hasAnyJob).toBe(false)
        expect(s.hasSubmittedCode).toBe(false)
        expect(s.codeDecision).toBeNull()
        expect(s.codeAwaitingDecision).toBe(false)
        expect(s.hasResults).toBe(false)
        expect(s.isDraft).toBe(true)
    })

    it('CODE-APPROVED stays approved even with a later CODE-SCANNED on the same job', () => {
        const s = projectStudyState(
            raw({ status: 'APPROVED', jobs: [job(ID1, ['CODE-SUBMITTED', 'CODE-APPROVED', 'CODE-SCANNED'])] }),
        )
        expect(s.codeDecision).toBe('CODE-APPROVED')
        expect(s.codeAwaitingDecision).toBe(false)
    })

    it('resubmission: older approved job + newer submitted-only job → awaiting on latest, not masked', () => {
        const older = job(ID1, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED'])
        const newer = job(ID2, ['CODE-SUBMITTED'])
        const s = projectStudyState(raw({ status: 'APPROVED', jobs: [older, newer] }))
        expect(s.codeDecision).toBeNull()
        expect(s.codeAwaitingDecision).toBe(true)
    })

    // A same-job resubmit appends a second CODE-SUBMITTED, so submittedCount exceeds decisionCount
    // and the prior decision is no longer live.
    it('same-job resubmit after changes-requested → awaiting decision, decision no longer live', () => {
        const resubmitted = job(ID1, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED', 'CODE-SUBMITTED'])
        const s = projectStudyState(raw({ status: 'APPROVED', jobs: [resubmitted] }))
        expect(s.codeDecision).toBeNull()
        expect(s.codeAwaitingDecision).toBe(true)
    })

    // OTTER-641: the stale CODE-CHANGES-REQUESTED must not outlive the live decision.
    it('same-job resubmit then approved → CODE-APPROVED, not the stale changes-requested', () => {
        const approved = job(ID1, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED', 'CODE-SUBMITTED', 'CODE-APPROVED'])
        const s = projectStudyState(raw({ status: 'APPROVED', jobs: [approved] }))
        expect(s.codeDecision).toBe('CODE-APPROVED')
        expect(s.codeAwaitingDecision).toBe(false)
    })

    // The same stale-decision drop applies when the resubmit is rejected (OTTER-641).
    it('same-job resubmit then rejected → CODE-REJECTED, not the stale changes-requested', () => {
        const rejected = job(ID1, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED', 'CODE-SUBMITTED', 'CODE-REJECTED'])
        const s = projectStudyState(raw({ status: 'APPROVED', jobs: [rejected] }))
        expect(s.codeDecision).toBe('CODE-REJECTED')
        expect(s.codeAwaitingDecision).toBe(false)
    })

    it('approved job then execution starts → the enclave stage follows execution', () => {
        const running = job(ID1, [
            'CODE-SUBMITTED',
            'CODE-CHANGES-REQUESTED',
            'CODE-SUBMITTED',
            'CODE-APPROVED',
            'JOB-READY',
        ])
        const s = projectStudyState(raw({ status: 'APPROVED', jobs: [running] }))
        expect(s.executionStage).toBe('JOB-READY')
        expect(s.isExecuting).toBe(true)
    })

    it('agreements acked booleans map from the two columns', () => {
        const s = projectStudyState(raw({ researcherAgreementsAckedAt: new Date(), reviewerAgreementsAckedAt: null }))
        expect(s.researcherAgreementsAcked).toBe(true)
        expect(s.reviewerAgreementsAcked).toBe(false)
    })

    it('hasSavedEdits / hasSavedCodeEdits read the draft-note columns', () => {
        const s = projectStudyState(raw({ proposalResubmissionNoteDraft: 'wip', codeResubmissionNoteDraft: null }))
        expect(s.hasSavedEdits).toBe(true)
        expect(s.hasSavedCodeEdits).toBe(false)
    })

    it('results present → hasResults and the right boolean, latest job only', () => {
        const s = projectStudyState(
            raw({ status: 'APPROVED', jobs: [job(ID2, ['CODE-SUBMITTED', 'CODE-APPROVED', 'FILES-APPROVED'])] }),
        )
        expect(s.hasResults).toBe(true)
        expect(s.resultsApproved).toBe(true)
        expect(s.resultsDisplayStatus).toBe('FILES-APPROVED')
    })

    // Status changes are append-only, so a JOB-RUNNING row survives forever; gating on results
    // stops "ever ran" reading as "executing".
    describe('isExecuting (live execution window)', () => {
        it('running, no results yet → executing', () => {
            const s = projectStudyState(
                raw({ status: 'APPROVED', jobs: [job(ID1, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING'])] }),
            )
            expect(s.isExecuting).toBe(true)
        })

        it('ran then completed (RUN-COMPLETE) → no longer executing', () => {
            const s = projectStudyState(
                raw({
                    status: 'APPROVED',
                    jobs: [job(ID1, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'RUN-COMPLETE'])],
                }),
            )
            expect(s.isExecuting).toBe(false)
        })

        it('ran then files-approved → no longer executing', () => {
            const s = projectStudyState(
                raw({
                    status: 'APPROVED',
                    jobs: [job(ID1, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'FILES-APPROVED'])],
                }),
            )
            expect(s.isExecuting).toBe(false)
        })

        // A bare JOB-ERRORED is hidden from the researcher until a reviewer files a decision.
        it('ran then errored, no reviewer decision → still executing (errored result hidden)', () => {
            const s = projectStudyState(
                raw({
                    status: 'APPROVED',
                    jobs: [job(ID1, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'JOB-ERRORED'])],
                }),
            )
            expect(s.isExecuting).toBe(true)
        })

        it('errored then reviewer files-rejected → no longer executing (result now visible)', () => {
            const s = projectStudyState(
                raw({
                    status: 'APPROVED',
                    jobs: [
                        job(ID1, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'JOB-ERRORED', 'FILES-REJECTED']),
                    ],
                }),
            )
            expect(s.isExecuting).toBe(false)
        })

        it('errored then reviewer files-approved → no longer executing (result released to researcher)', () => {
            const s = projectStudyState(
                raw({
                    status: 'APPROVED',
                    jobs: [
                        job(ID1, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'JOB-ERRORED', 'FILES-APPROVED']),
                    ],
                }),
            )
            expect(s.isExecuting).toBe(false)
        })

        it('packaging error (JOB-ERRORED, never ran) → not executing (no running status present)', () => {
            const s = projectStudyState(
                raw({ status: 'APPROVED', jobs: [job(ID1, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-ERRORED'])] }),
            )
            expect(s.isExecuting).toBe(false)
        })
    })

    it('hasStep2Progress: false for a fresh draft, true once any Step 2 field is set', () => {
        expect(projectStudyState(raw({ status: 'DRAFT' })).hasStep2Progress).toBe(false)
        expect(projectStudyState(raw({ status: 'DRAFT', piUserId: 'pi-1' })).hasStep2Progress).toBe(true)
        expect(projectStudyState(raw({ status: 'DRAFT', datasets: ['ds-1'] })).hasStep2Progress).toBe(true)
        expect(projectStudyState(raw({ status: 'DRAFT', researchQuestions: { q: 1 } })).hasStep2Progress).toBe(true)
        expect(projectStudyState(raw({ status: 'DRAFT', datasets: [] })).hasStep2Progress).toBe(false)
    })

    // In collaborative mode Step 2 autosaves into Yjs and leaves every column empty until an
    // explicit flush, so the document alone has to count as progress (OTTER-572).
    it('hasStep2Progress: true from the collaborative document with every Step 2 column empty', () => {
        const s = projectStudyState(raw({ status: 'DRAFT', hasStep2CollabDoc: true }))
        expect(s.hasStep2Progress).toBe(true)
    })

    // Launching the IDE from Explore example data opens a round job before any proposal text exists.
    it('hasStep2Progress: true for a draft whose only progress is a job from exploring example data', () => {
        const s = projectStudyState(raw({ status: 'DRAFT', jobs: [job(ID1, ['INITIATED'])] }))
        expect(s.hasStep2Progress).toBe(true)
    })

    it('hasCodeRound: a job counts once the proposal is approved or code was submitted from it', () => {
        const explored = [job(ID1, ['INITIATED'])]
        for (const status of ['DRAFT', 'PENDING-REVIEW', 'CHANGE-REQUESTED', 'REJECTED'] as const) {
            const s = projectStudyState(raw({ status, jobs: explored }))
            expect(s.hasAnyJob).toBe(true)
            expect(s.hasCodeRound).toBe(false)
        }
        expect(projectStudyState(raw({ status: 'APPROVED' })).hasCodeRound).toBe(false)
        expect(projectStudyState(raw({ status: 'APPROVED', jobs: explored })).hasCodeRound).toBe(true)
        // A code rejection that ended the study left it REJECTED with its submitted code.
        const rejected = raw({ status: 'REJECTED', jobs: [job(ID1, ['CODE-SUBMITTED', 'CODE-REJECTED'])] })
        expect(projectStudyState(rejected).hasCodeRound).toBe(true)
    })

    // Neither persistence layer clears itself on submit, so the projection has to gate.
    it('hasStep2Progress: false for every non-DRAFT status, from any layer', () => {
        const statuses: RawStudyState['status'][] = ['PENDING-REVIEW', 'APPROVED', 'REJECTED', 'CHANGE-REQUESTED']
        for (const status of statuses) {
            expect(projectStudyState(raw({ status, piUserId: 'pi-1' })).hasStep2Progress).toBe(false)
            expect(projectStudyState(raw({ status, hasStep2CollabDoc: true })).hasStep2Progress).toBe(false)
            expect(projectStudyState(raw({ status, jobs: [job(ID1, ['INITIATED'])] })).hasStep2Progress).toBe(false)
        }
    })
})

// The rule of latestJobQuery; real histories never order rounds and ids differently, so pin it here.
describe('latestJob', () => {
    it('selects the higher round before the newer id', () => {
        const older = job(ID1, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED', 'CODE-SUBMITTED'], 2)
        const newer = job(ID2, ['CODE-SUBMITTED'], 1)
        expect(latestJob([older, newer])).toBe(older)
    })

    it('skips a newer job that is still INITIATED', () => {
        const decided = job(ID1, ['INITIATED', 'CODE-SUBMITTED', 'CODE-APPROVED', 'RUN-COMPLETE', 'FILES-APPROVED'])
        const opened = job(ID2, ['INITIATED'], 2)
        expect(latestJob([decided, opened])).toBe(decided)
    })

    it('selects the INITIATED job when no job is submitted', () => {
        const opened = job(ID1, ['INITIATED'])
        expect(latestJob([opened])).toBe(opened)
    })
})

describe('nextCodeRoundInDraft', () => {
    const DECIDED = ['INITIATED', 'CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'RUN-COMPLETE']
    const nextRoundDraft = (statuses: readonly string[]) =>
        projectStudyState(raw({ status: 'APPROVED', jobs: [job(ID1, statuses), job(ID2, ['INITIATED'], 2)] }))

    it('is set when Edit code opened a round after shared outputs, and the decided round still drives the rest', () => {
        const s = nextRoundDraft([...DECIDED, 'FILES-APPROVED'])
        expect(s.nextCodeRoundInDraft).toBe(true)
        expect(s.hasSubmittedCode).toBe(true)
        expect(s.resultsApproved).toBe(true)
    })

    it('is set when Edit code opened a round after feedback only', () => {
        const s = nextRoundDraft([...DECIDED, 'FILES-REJECTED'])
        expect(s.nextCodeRoundInDraft).toBe(true)
        expect(s.resultsRejected).toBe(true)
    })

    it('is set for the dashboard row, which carries only the newest job', () => {
        const s = projectStudyState(raw({ status: 'APPROVED', jobs: [job(ID2, ['INITIATED'], 2)] }))
        expect(s.nextCodeRoundInDraft).toBe(true)
    })

    it('is not set for a first-round draft', () => {
        const s = projectStudyState(raw({ status: 'APPROVED', jobs: [job(ID1, ['INITIATED'])] }))
        expect(s.nextCodeRoundInDraft).toBe(false)
    })

    it('is not set once the later round is submitted', () => {
        const s = projectStudyState(
            raw({
                status: 'APPROVED',
                jobs: [job(ID1, [...DECIDED, 'FILES-APPROVED']), job(ID2, ['INITIATED', 'CODE-SUBMITTED'], 2)],
            }),
        )
        expect(s.nextCodeRoundInDraft).toBe(false)
    })

    it('is not set for a change-requested job that reached round 2', () => {
        const s = projectStudyState(
            raw({
                status: 'APPROVED',
                jobs: [job(ID1, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED', 'CODE-SUBMITTED'], 2)],
            }),
        )
        expect(s.nextCodeRoundInDraft).toBe(false)
    })
})

describe('runErrored', () => {
    const runErrored = (statuses: string[]) =>
        projectStudyState(raw({ status: 'APPROVED', jobs: [job(ID1, statuses)] })).runErrored

    // Rare but reachable, see StudyState.runErrored: a logs-only delivery followed by one carrying
    // results appends both rows to the same job.
    it('separates a failed run from a packaging error that a RUN-COMPLETE followed', () => {
        expect(runErrored(['JOB-ERRORED'])).toBe(true)
        expect(runErrored(['JOB-ERRORED', 'RUN-COMPLETE'])).toBe(false)
        expect(runErrored(['RUN-COMPLETE'])).toBe(false)
        expect(runErrored(['CODE-SUBMITTED'])).toBe(false)
    })
})

describe('executionStage', () => {
    const stageOf = (statuses: string[]) =>
        projectStudyState(raw({ status: 'APPROVED', jobs: [job(ID1, statuses)] })).executionStage

    it('is the furthest enclave stage present, whatever the row order', () => {
        expect(stageOf(['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'JOB-PACKAGING'])).toBe('JOB-RUNNING')
        expect(stageOf(['CODE-APPROVED', 'JOB-PROVISIONING', 'JOB-READY'])).toBe('JOB-PROVISIONING')
        expect(stageOf(['CODE-APPROVED', 'JOB-PACKAGING'])).toBe('JOB-PACKAGING')
    })

    it('is null before packaging starts', () => {
        expect(stageOf(['CODE-SUBMITTED', 'CODE-APPROVED'])).toBeNull()
    })
})

describe('resultsViewed', () => {
    it('reads the RESULTS-VIEWED row on the latest job only', () => {
        const viewedRound = job(ID1, [
            'CODE-SUBMITTED',
            'CODE-APPROVED',
            'RUN-COMPLETE',
            'FILES-APPROVED',
            'RESULTS-VIEWED',
        ])
        expect(projectStudyState(raw({ status: 'APPROVED', jobs: [viewedRound] })).resultsViewed).toBe(true)

        const resubmitted = job(ID2, ['CODE-SUBMITTED'])
        expect(projectStudyState(raw({ status: 'APPROVED', jobs: [viewedRound, resubmitted] })).resultsViewed).toBe(
            false,
        )
    })
})

describe('codeDecisionForScreen', () => {
    it('reads the decision off the screen the table picked', () => {
        expect(codeDecisionForScreen('code-approved', { codeDecision: 'CODE-APPROVED' })).toEqual({
            screen: 'code-approved',
            status: 'CODE-APPROVED',
        })
        expect(codeDecisionForScreen('code-feedback', { codeDecision: 'CODE-CHANGES-REQUESTED' })).toEqual({
            screen: 'code-feedback',
            status: 'CODE-CHANGES-REQUESTED',
        })
        expect(codeDecisionForScreen('code-feedback', { codeDecision: 'CODE-REJECTED' })).toEqual({
            screen: 'code-feedback',
            status: 'CODE-REJECTED',
        })
    })

    // Why the helper needs no isExecuting term of its own: an approved study running in the enclave
    // never reaches this pair carrying anything but the approval. /view resolves it to
    // outputs-pending, and /view/code — which excludes that screen — lands on code-approved by the
    // live CODE-APPROVED decision.
    it('needs no executing case: an executing study reaches this pair only as code-approved', () => {
        const executing = projectStudyState(
            raw({ status: 'APPROVED', jobs: [job(ID1, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING'])] }),
        )
        expect(executing.isExecuting).toBe(true)
        expect(resolveScreen('researcher', executing).screen).toBe('outputs-pending')
        expect(resolveResearcherCodeScreen(executing)?.screen).toBe('code-approved')
        expect(codeDecisionForScreen('code-approved', executing)?.status).toBe('CODE-APPROVED')
    })

    it('returns null for anything the table did not route here, so the route 404s', () => {
        expect(codeDecisionForScreen('outputs-awaiting-review', { codeDecision: 'CODE-APPROVED' })).toBeNull()
        expect(codeDecisionForScreen('outputs-pending', { codeDecision: 'CODE-APPROVED' })).toBeNull()
        // No live decision (mid-resubmission): code-feedback has nothing to display.
        expect(codeDecisionForScreen('code-feedback', { codeDecision: null })).toBeNull()
    })
})

// The three outputs-decision predicates split the reviewer's decision between three researcher
// screens. What matters is not only each one's truth table but that no two ever claim the same
// state — otherwise the rule table's ORDER would silently decide which screen renders, and a future
// reorder would move users between pages. Driven off the projection rather than hand-built
// StudyState literals so a change in how the FILES-*/JOB-ERRORED rows project is caught here too.
describe('outputs-decision predicates are disjoint', () => {
    const PREDICATES = {
        shared: isOutputsSharedOutcome,
        erroredShared: isErroredOutputsSharedOutcome,
        feedbackOnly: isFeedbackOnlyOutcome,
    }

    const OUTCOME_STATUSES = ['RUN-COMPLETE', 'JOB-ERRORED', 'FILES-APPROVED', 'FILES-REJECTED'] as const
    type OutcomeStatus = (typeof OUTCOME_STATUSES)[number]

    const powerSet = <T>(items: readonly T[]): T[][] =>
        items.reduce<T[][]>((sets, item) => [...sets, ...sets.map((set) => [...set, item])], [[]])

    const claimants = (statuses: readonly OutcomeStatus[]) => {
        const s = projectStudyState(raw({ status: 'APPROVED', jobs: [job(ID1, ['CODE-SUBMITTED', ...statuses])] }))
        return Object.entries(PREDICATES)
            .filter(([, predicate]) => predicate(s))
            .map(([name]) => name)
    }

    // The known overlap, expressed as a rule rather than a listed combination: it is EVERY subset
    // carrying an errored run plus both FILES-* rows, which is two of the sixteen (with and without
    // RUN-COMPLETE), not one. Hand-listing it would let the four-status case fail the sweep below.
    const isKnownOverlap = (combo: readonly OutcomeStatus[]) =>
        combo.includes('JOB-ERRORED') && combo.includes('FILES-APPROVED') && combo.includes('FILES-REJECTED')

    // Exhaustive rather than case-by-case (PR #1003 review): the previous tests covered the
    // combinations we happened to think of, so a fourth predicate could have been added without
    // anything failing. This sweeps all 2^4 status subsets.
    // Each row is wrapped so vitest passes the whole combination as ONE argument rather than
    // spreading its statuses across parameters.
    const sweep = powerSet(OUTCOME_STATUSES)
        .filter((combo) => !isKnownOverlap(combo))
        .map((combo) => [combo] as [OutcomeStatus[]])

    it.each(sweep)('at most one predicate claims %j', (statuses) => {
        const claimed = claimants(statuses)
        const label = statuses.join('+') || '(no outcome rows)'
        expect(claimed.length, `${label} claimed by [${claimed}]`).toBeLessThanOrEqual(1)
    })

    // Spot-checks that each predicate claims the state it exists for — disjointness alone would be
    // satisfied by three predicates that never fire.
    it('routes each decided outcome to exactly its own predicate', () => {
        expect(claimants(['RUN-COMPLETE', 'FILES-APPROVED'])).toEqual(['shared'])
        expect(claimants(['JOB-ERRORED', 'FILES-APPROVED'])).toEqual(['erroredShared'])
        expect(claimants(['RUN-COMPLETE', 'FILES-REJECTED'])).toEqual(['feedbackOnly'])
        expect(claimants(['JOB-ERRORED', 'FILES-REJECTED'])).toEqual(['feedbackOnly'])
    })

    it('leaves an undecided run to none of them', () => {
        expect(claimants(['RUN-COMPLETE'])).toEqual([])
        expect(claimants(['JOB-ERRORED'])).toEqual([])
    })

    // Unreachable via submitOutputsDecisionAction, which refuses a second decision on a job, but the
    // QA status route and the legacy approve/reject actions can write both rows.
    it('gives a clean job carrying BOTH FILES-* rows to feedback-only alone, never outputs-shared', () => {
        expect(claimants(['RUN-COMPLETE', 'FILES-APPROVED', 'FILES-REJECTED'])).toEqual(['feedbackOnly'])
    })

    // The one overlap this card does not own. Excluded from the sweep above and asserted here
    // instead, so the ambiguity stays visible and a future change to either predicate has to
    // acknowledge it rather than silently widening the allow-list.
    it('documents the one remaining overlap: errored + both FILES-* rows', () => {
        expect(claimants(['JOB-ERRORED', 'FILES-APPROVED', 'FILES-REJECTED'])).toEqual([
            'erroredShared',
            'feedbackOnly',
        ])
        expect(claimants(['RUN-COMPLETE', 'JOB-ERRORED', 'FILES-APPROVED', 'FILES-REJECTED'])).toEqual([
            'erroredShared',
            'feedbackOnly',
        ])
    })
})
