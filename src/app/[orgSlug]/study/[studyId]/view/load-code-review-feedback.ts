import { getCodeReviewFeedbackAction } from '@/server/actions/review-feedback.actions'
import { loadFeedbackEntries } from './load-feedback-entries'

export const loadCodeReviewFeedback = (studyId: string, sourceOrgId?: string) =>
    loadFeedbackEntries((params) => getCodeReviewFeedbackAction({ ...params, sourceOrgId }), studyId)
