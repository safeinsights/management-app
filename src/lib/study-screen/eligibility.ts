import { isOutputsDecided } from './state'
import type { StudyState } from './state.types'

// "Any resubmittable fact present" equals "the latest decision is resubmittable" because FILES-*
// are round-closing and CODE-REJECTED is terminal.
export const canResearcherResubmitCode = (s: StudyState): boolean =>
    s.codeDecision === 'CODE-CHANGES-REQUESTED' || isOutputsDecided(s)

// The round Edit code reopened is resubmitted from /resubmit, never from /code, which still shows the
// decided round's submission. The eligibility check keeps a stray state from landing on a 404.
export const isCodeResubmissionInDraft = (s: StudyState): boolean =>
    s.nextCodeRoundInDraft && canResearcherResubmitCode(s)

// /code's Submit is one-shot per round, which is what its confirmation modal promises. Keyed on
// hasSubmittedCode rather than codeAwaitingDecision so a decided round stays closed too: once a
// round has been submitted the way on is /resubmit, which requires a resubmission note (OTTER-693).
// Approved only: a draft that explored example data already has a round job.
export const canResearcherSubmitCodeForReview = (s: StudyState): boolean =>
    s.status === 'APPROVED' && !s.hasSubmittedCode

// The surfaces that write workspace files: a draft's Explore example data tab, /code before its one
// submission, and /resubmit after a decision reopens the round.
export const canResearcherChangeCodeFiles = (s: StudyState): boolean =>
    s.isDraft || canResearcherSubmitCodeForReview(s) || canResearcherResubmitCode(s)

// Explore example data has no upload: files arrive from the researcher's machine only on /code and
// /resubmit.
export const canResearcherUploadCodeFiles = (s: StudyState): boolean =>
    s.status === 'APPROVED' && canResearcherChangeCodeFiles(s)
