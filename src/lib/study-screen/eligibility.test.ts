import { describe, it, expect } from 'vitest'
import { rawJob } from '@/tests/unit/job-histories'
import type { RawJob, RawStudyState } from './state.types'
import { projectStudyState } from './state'
import {
    canResearcherChangeCodeFiles,
    canResearcherResubmitCode,
    canResearcherSubmitCodeForReview,
    canResearcherUploadCodeFiles,
    isCodeResubmissionInDraft,
} from './eligibility'

const job = rawJob

const stateFor = (jobs: RawJob[]): RawStudyState => ({
    status: 'APPROVED',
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
    jobs,
})

const canResubmit = (jobs: RawJob[]) => canResearcherResubmitCode(projectStudyState(stateFor(jobs)))
const canSubmit = (jobs: RawJob[]) => canResearcherSubmitCodeForReview(projectStudyState(stateFor(jobs)))
const canChangeFiles = (jobs: RawJob[]) => canResearcherChangeCodeFiles(projectStudyState(stateFor(jobs)))

const ID = '019000000000-0000-0000-0000-000000000001'
const ID2 = '019000000000-0000-0000-0000-000000000002'

describe('canResearcherResubmitCode', () => {
    it('true for a live CODE-CHANGES-REQUESTED decision', () => {
        expect(canResubmit([job(ID, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED'])])).toBe(true)
    })

    it('false when CODE-CHANGES-REQUESTED is stale (a fresh CODE-SUBMITTED was appended)', () => {
        expect(canResubmit([job(ID, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED', 'CODE-SUBMITTED'])])).toBe(false)
    })

    it('true for FILES-APPROVED even when a later CODE-SCANNED sorts first (the QA video scenario)', () => {
        expect(
            canResubmit([
                job(ID, ['CODE-SUBMITTED', 'CODE-APPROVED', 'RUN-COMPLETE', 'FILES-APPROVED', 'CODE-SCANNED']),
            ]),
        ).toBe(true)
    })

    it('true for FILES-REJECTED', () => {
        expect(canResubmit([job(ID, ['CODE-SUBMITTED', 'CODE-APPROVED', 'RUN-COMPLETE', 'FILES-REJECTED'])])).toBe(true)
    })

    it('false for a code-approved study with no results decision yet', () => {
        expect(canResubmit([job(ID, ['CODE-SUBMITTED', 'CODE-APPROVED'])])).toBe(false)
    })

    it('false for a terminal CODE-REJECTED', () => {
        expect(canResubmit([job(ID, ['CODE-SUBMITTED', 'CODE-REJECTED'])])).toBe(false)
    })

    it('false while code is awaiting a first decision', () => {
        expect(canResubmit([job(ID, ['CODE-SUBMITTED', 'CODE-SCANNED'])])).toBe(false)
    })

    // The reviewer must record a FILES-* decision on the errored run before resubmit is offered.
    it('false for a bare JOB-ERRORED run awaiting the reviewer files decision', () => {
        expect(canResubmit([job(ID, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'JOB-ERRORED'])])).toBe(false)
    })

    it('true once an errored run is decided FILES-REJECTED', () => {
        expect(
            canResubmit([job(ID, ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'JOB-ERRORED', 'FILES-REJECTED'])]),
        ).toBe(true)
    })

    it('false with no jobs', () => {
        expect(canResubmit([])).toBe(false)
    })

    it('true from the latest submitted round when a prior round closed with FILES-APPROVED', () => {
        expect(
            canResubmit([
                job(ID, ['CODE-SUBMITTED', 'FILES-APPROVED']),
                job(ID2, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED']),
            ]),
        ).toBe(true)
    })

    // A mid-resubmit upload opens a baseline INITIATED-only job, which latestJob's prefer-submitted
    // filter must skip so eligibility still reads the last submitted round (OTTER-601).
    it('true when a later baseline-only INITIATED job trails a FILES-APPROVED round', () => {
        expect(canResubmit([job(ID, ['CODE-SUBMITTED', 'FILES-APPROVED']), job(ID2, ['INITIATED'])])).toBe(true)
    })
})

describe('canResearcherSubmitCodeForReview', () => {
    it('true before any job exists', () => {
        expect(canSubmit([])).toBe(true)
    })

    it('true for a baseline INITIATED-only job', () => {
        expect(canSubmit([job(ID, ['INITIATED'])])).toBe(true)
    })

    it('false while code is awaiting a first decision', () => {
        expect(canSubmit([job(ID, ['CODE-SUBMITTED', 'CODE-SCANNED'])])).toBe(false)
    })

    it('false once code is approved', () => {
        expect(canSubmit([job(ID, ['CODE-SUBMITTED', 'CODE-APPROVED'])])).toBe(false)
    })

    it('false for a terminal CODE-REJECTED', () => {
        expect(canSubmit([job(ID, ['CODE-SUBMITTED', 'CODE-REJECTED'])])).toBe(false)
    })

    // The round reopens on /resubmit, which requires a resubmission note, so /code stays shut.
    it('false after a change request', () => {
        expect(canSubmit([job(ID, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED'])])).toBe(false)
    })

    it('false once the outputs are decided', () => {
        expect(canSubmit([job(ID, ['CODE-SUBMITTED', 'CODE-APPROVED', 'RUN-COMPLETE', 'FILES-APPROVED'])])).toBe(false)
    })

    // latestJob's prefer-submitted filter is what stops the baseline job reopening /code.
    it('false when a later baseline-only INITIATED job trails a submitted round', () => {
        expect(canSubmit([job(ID, ['CODE-SUBMITTED', 'FILES-APPROVED']), job(ID2, ['INITIATED'])])).toBe(false)
    })
})

describe('canResearcherChangeCodeFiles', () => {
    it('true before the first submission', () => {
        expect(canChangeFiles([job(ID, ['INITIATED'])])).toBe(true)
    })

    it('false while code is under review', () => {
        expect(canChangeFiles([job(ID, ['CODE-SUBMITTED', 'CODE-SCANNED'])])).toBe(false)
    })

    it('false once code is approved and the run has not been decided', () => {
        expect(canChangeFiles([job(ID, ['CODE-SUBMITTED', 'CODE-APPROVED'])])).toBe(false)
    })

    it('false for a terminal CODE-REJECTED', () => {
        expect(canChangeFiles([job(ID, ['CODE-SUBMITTED', 'CODE-REJECTED'])])).toBe(false)
    })

    // The two states /resubmit serves: it must keep writing files even though /code is shut.
    it('true after a change request, where /resubmit edits the same round', () => {
        expect(canChangeFiles([job(ID, ['CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED'])])).toBe(true)
    })

    it('true once the outputs are decided and the next round is open', () => {
        expect(canChangeFiles([job(ID, ['CODE-SUBMITTED', 'CODE-APPROVED', 'RUN-COMPLETE', 'FILES-REJECTED'])])).toBe(
            true,
        )
    })
})

describe('eligibility by proposal status', () => {
    const before = (status: RawStudyState['status'], jobs: RawJob[] = []) =>
        projectStudyState({ ...stateFor(jobs), status })
    const EXPLORED = [job(ID, ['INITIATED'])]

    it('lets a draft change files in the IDE, with or without a job from exploring', () => {
        expect(canResearcherChangeCodeFiles(before('DRAFT'))).toBe(true)
        expect(canResearcherChangeCodeFiles(before('DRAFT', EXPLORED))).toBe(true)
    })

    it('refuses a draft both uploads and a code submission, even once it has explored', () => {
        expect(canResearcherUploadCodeFiles(before('DRAFT', EXPLORED))).toBe(false)
        expect(canResearcherSubmitCodeForReview(before('DRAFT', EXPLORED))).toBe(false)
    })

    it.each(['PENDING-REVIEW', 'CHANGE-REQUESTED', 'REJECTED'] as const)(
        'locks the files of a %s proposal that explored before submitting',
        (status) => {
            expect(canResearcherChangeCodeFiles(before(status, EXPLORED))).toBe(false)
            expect(canResearcherUploadCodeFiles(before(status, EXPLORED))).toBe(false)
            expect(canResearcherSubmitCodeForReview(before(status, EXPLORED))).toBe(false)
        },
    )

    it('opens uploads once approved, and closes them with the submission', () => {
        expect(canResearcherUploadCodeFiles(before('APPROVED', EXPLORED))).toBe(true)
        expect(canResearcherUploadCodeFiles(before('APPROVED', [job(ID, ['CODE-SUBMITTED'])]))).toBe(false)
    })
})

describe('isCodeResubmissionInDraft', () => {
    const DECIDED = ['CODE-SUBMITTED', 'CODE-APPROVED', 'RUN-COMPLETE']
    const inDraft = (jobs: RawJob[]) => isCodeResubmissionInDraft(projectStudyState(stateFor(jobs)))

    it('true for a round Edit code opened after shared outputs or after feedback only', () => {
        for (const decision of ['FILES-APPROVED', 'FILES-REJECTED']) {
            expect(inDraft([job(ID, [...DECIDED, decision]), job(ID2, ['INITIATED'], 2)])).toBe(true)
        }
    })

    it('false while the decided round has no later round open', () => {
        expect(inDraft([job(ID, [...DECIDED, 'FILES-APPROVED'])])).toBe(false)
    })

    it('false for a first-round draft', () => {
        expect(inDraft([job(ID, ['INITIATED'])])).toBe(false)
    })

    it('false when nothing before the open round is resubmittable', () => {
        expect(inDraft([job(ID2, ['INITIATED'], 2)])).toBe(false)
    })
})
