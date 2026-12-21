import type { StudyState } from './state.types'

// The only place in the test tree that spells `StudyState` out as a literal, so adding a field to
// the type means updating one object.
export const studyState = (overrides: Partial<StudyState> = {}): StudyState => ({
    status: 'DRAFT',
    isDraft: true,
    hasStep2Progress: false,
    researcherAgreementsAcked: false,
    reviewerAgreementsAcked: false,
    hasAnyJob: false,
    hasCodeRound: false,
    hasSubmittedCode: false,
    codeDecision: null,
    codeAwaitingDecision: false,
    isExecuting: false,
    hasResults: false,
    resultsApproved: false,
    resultsRejected: false,
    resultsErrored: false,
    runErrored: false,
    resultsDisplayStatus: null,
    resultsViewed: false,
    outputsReviewTurn: 'open',
    executionStage: null,
    nextCodeRoundInDraft: false,
    hasSavedEdits: false,
    hasSavedCodeEdits: false,
    ...overrides,
})
