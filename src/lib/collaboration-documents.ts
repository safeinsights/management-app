export type ProposalTextFieldKey = 'researchQuestions' | 'projectSummary' | 'impact' | 'additionalNotes'

const PROPOSAL_TEXT_FIELD_KEYS: ProposalTextFieldKey[] = [
    'researchQuestions',
    'projectSummary',
    'impact',
    'additionalNotes',
]

export const REVIEW_FEEDBACK_PREFIX = 'review-feedback-'
export const CODE_REVIEW_FEEDBACK_PREFIX = 'code-review-feedback-'
export const OUTPUTS_REVIEW_FEEDBACK_PREFIX = 'outputs-review-feedback-'
export const PROPOSAL_PREFIX = 'proposal-'
export const CODE_SUBMISSION_PREFIX = 'code-submission-'
export const CODE_RESUBMISSION_NOTE_PREFIX = 'code-resubmission-note-'
export const STUDY_EVENTS_PREFIX = 'study-events-'
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const PROPOSAL_TEXT_SLUGS = ['research-questions', 'project-summary', 'impact', 'additional-notes'] as const
export type ProposalTextSlug = (typeof PROPOSAL_TEXT_SLUGS)[number]

const FIELD_TO_SLUG: Record<ProposalTextFieldKey, ProposalTextSlug> = {
    researchQuestions: 'research-questions',
    projectSummary: 'project-summary',
    impact: 'impact',
    additionalNotes: 'additional-notes',
}

const SLUG_TO_FIELD: Record<string, ProposalTextFieldKey> = Object.fromEntries(
    Object.entries(FIELD_TO_SLUG).map(([key, slug]) => [slug, key as ProposalTextFieldKey]),
)

// Exported so hasStep2CollabDocSql, which builds this name from a study id column, reuses the
// convention instead of re-spelling it.
export const PROPOSAL_FIELDS_SUFFIX = '-fields'

export const proposalFieldsDocName = (studyId: string) => `${PROPOSAL_PREFIX}${studyId}${PROPOSAL_FIELDS_SUFFIX}`

// Exported for the same reason as PROPOSAL_FIELDS_SUFFIX.
export const proposalTextFieldSuffix = (slug: ProposalTextSlug) => `-${slug}`

export const PROPOSAL_FIELDS_MAP_NAME = 'fields'

// Each draft decision lives in its screen's feedback document, so it gets that document's authorization and
// submit-time delete (OTTER-758, OTTER-947).
export const PROPOSAL_DECISION_MAP_NAME = 'proposalReviewDecision'
export const CODE_DECISION_MAP_NAME = 'codeReviewDecision'
export const OUTPUTS_DECISION_MAP_NAME = 'outputsDecision'

export const proposalTextFieldDocName = (studyId: string, fieldKey: ProposalTextFieldKey) =>
    `${PROPOSAL_PREFIX}${studyId}${proposalTextFieldSuffix(FIELD_TO_SLUG[fieldKey])}`

// Versioning is a round boundary: a stale client still connected from round N-1 cannot
// write into round N's document.
export const reviewFeedbackDocNameForVersion = (studyId: string, version: number) =>
    `${REVIEW_FEEDBACK_PREFIX}${studyId}-v${version}`

// Versioned for the same round-boundary reason as review feedback. `version` is the version
// the RESUBMISSION-NOTE comment will take on submit.
export const proposalResubmissionNoteDocNameForVersion = (studyId: string, version: number) =>
    `${PROPOSAL_PREFIX}${studyId}-resubmission-note-v${version}`

// Each Data Partner of a fusion study drafts its own feedback, so one cannot read or overwrite another's.
export const fusionReviewFeedbackDocName = (studyId: string, version: number, orgId: string) =>
    `${reviewFeedbackDocNameForVersion(studyId, version)}${REVIEW_FEEDBACK_ORG_INFIX}${orgId}`

export const REVIEW_FEEDBACK_ORG_INFIX = '-org-'

// The organization part is present only on a fusion study's document.
export const REVIEW_FEEDBACK_SUFFIX_RE =
    /^-v([1-9]\d*)(?:-org-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?$/i

// Versioned like the proposal note: the version is the count of CODE resubmission notes plus one,
// so a resubmitted round's tab cannot write into the next round (OTTER-1147).
export const codeResubmissionNoteDocNameForVersion = (studyId: string, version: number) =>
    `${CODE_RESUBMISSION_NOTE_PREFIX}${studyId}-v${version}`

const VERSION_SUFFIX_RE = /^-v([1-9]\d*)$/

export const RESUBMISSION_NOTE_SUFFIX_RE = /^resubmission-note-v([1-9]\d*)$/

export const codeReviewFeedbackDocName = (jobId: string) => `${CODE_REVIEW_FEEDBACK_PREFIX}${jobId}`

// Presence only (OTTER-753): the lab's code pages have no shared text, so this doc carries
// awareness and is never persisted. Their kick-out arrives on the study events doc.
export const codeSubmissionDocName = (studyId: string) => `${CODE_SUBMISSION_PREFIX}${studyId}`

// Receive-only: the editor relays the server's study change events here (OTTER-974).
export const studyEventsDocName = (studyId: string) => `${STUDY_EVENTS_PREFIX}${studyId}`

// Job-keyed rather than study-keyed (OTTER-675) so a later round's editor lands in a
// different Yjs room.
export const outputsReviewFeedbackDocName = (jobId: string) => `${OUTPUTS_REVIEW_FEEDBACK_PREFIX}${jobId}`

export type ParsedDocumentName =
    | { kind: 'proposal-fields'; studyId: string }
    | { kind: 'proposal-text'; studyId: string; fieldKey: ProposalTextFieldKey }
    | { kind: 'proposal-resubmission-note'; studyId: string; version: number }
    | { kind: 'code-resubmission-note'; studyId: string; version: number }
    | { kind: 'review-feedback'; studyId: string; version: number; orgId?: string }
    | { kind: 'code-review-feedback'; jobId: string }
    | { kind: 'outputs-review-feedback'; jobId: string }
    | { kind: 'study-events'; studyId: string }

export const parseVersionedStudyId = (remainder: string): { studyId: string; version: number } | null => {
    if (remainder.length < 36) return null
    const studyId = remainder.slice(0, 36)
    if (!UUID_RE.test(studyId)) return null
    const m = VERSION_SUFFIX_RE.exec(remainder.slice(36))
    if (!m) return null
    return { studyId, version: Number(m[1]) }
}

export const parseDocumentName = (name: string): ParsedDocumentName | null => {
    if (name.startsWith(STUDY_EVENTS_PREFIX)) {
        const studyId = name.slice(STUDY_EVENTS_PREFIX.length)
        return UUID_RE.test(studyId) ? { kind: 'study-events', studyId } : null
    }

    if (name.startsWith(OUTPUTS_REVIEW_FEEDBACK_PREFIX)) {
        const jobId = name.slice(OUTPUTS_REVIEW_FEEDBACK_PREFIX.length)
        if (!UUID_RE.test(jobId)) return null
        return { kind: 'outputs-review-feedback', jobId }
    }

    // Longer prefix first, or the review-feedback branch below would swallow these.
    if (name.startsWith(CODE_REVIEW_FEEDBACK_PREFIX)) {
        const jobId = name.slice(CODE_REVIEW_FEEDBACK_PREFIX.length)
        if (!UUID_RE.test(jobId)) return null
        return { kind: 'code-review-feedback', jobId }
    }

    if (name.startsWith(CODE_RESUBMISSION_NOTE_PREFIX)) {
        const parsed = parseVersionedStudyId(name.slice(CODE_RESUBMISSION_NOTE_PREFIX.length))
        return parsed ? { kind: 'code-resubmission-note', ...parsed } : null
    }

    if (name.startsWith(REVIEW_FEEDBACK_PREFIX)) {
        const remainder = name.slice(REVIEW_FEEDBACK_PREFIX.length)
        if (remainder.length < 36) return null
        const studyId = remainder.slice(0, 36)
        if (!UUID_RE.test(studyId)) return null
        const suffix = remainder.slice(36)
        const m = REVIEW_FEEDBACK_SUFFIX_RE.exec(suffix)
        if (!m) return null
        return { kind: 'review-feedback', studyId, version: Number(m[1]), ...(m[2] ? { orgId: m[2] } : {}) }
    }

    if (!name.startsWith(PROPOSAL_PREFIX)) return null
    const remainder = name.slice(PROPOSAL_PREFIX.length)
    if (remainder.length < 37) return null

    const studyId = remainder.slice(0, 36)
    if (!UUID_RE.test(studyId)) return null
    if (remainder[36] !== '-') return null
    const suffix = remainder.slice(37)

    if (suffix === 'fields') return { kind: 'proposal-fields', studyId }

    const noteMatch = RESUBMISSION_NOTE_SUFFIX_RE.exec(suffix)
    if (noteMatch) return { kind: 'proposal-resubmission-note', studyId, version: Number(noteMatch[1]) }

    const fieldKey = SLUG_TO_FIELD[suffix]
    if (!fieldKey) return null
    return { kind: 'proposal-text', studyId, fieldKey }
}

export { PROPOSAL_TEXT_FIELD_KEYS }

// The Postgres channel the server publishes study change events on, and the editor listens to.
export const STUDY_EVENTS_CHANNEL = 'study_events'

export const STUDY_CHANGES = [
    'job-status',
    'study-status',
    'proposal-submitted',
    'proposal-review-submitted',
    'code-submitted',
    'code-review-submitted',
    'outputs-review-submitted',
    'job-file-activity',
    // Sent by the editor itself after its LISTEN connection comes back, never through pg_notify.
    'resync',
] as const
export type StudyChange = (typeof STUDY_CHANGES)[number]

export type StudyEvent = {
    type: 'study-changed'
    studyId: string
    change: StudyChange
    jobId?: string
    submittedBy?: { name: string }
    orgName?: string
    originTabId?: string
}

const isBoundedString = (value: unknown, maxLength: number): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= maxLength

// Accepts the JSON text or the parsed value, and returns null for anything that is not an event.
export function parseStudyEvent(raw: unknown): StudyEvent | null {
    let value = raw
    if (typeof raw === 'string') {
        try {
            value = JSON.parse(raw)
        } catch {
            return null
        }
    }
    if (!value || typeof value !== 'object') return null
    const { type, studyId, change, jobId, submittedBy, orgName, originTabId } = value as Record<string, unknown>
    if (type !== 'study-changed') return null
    if (typeof studyId !== 'string' || !UUID_RE.test(studyId)) return null
    if (!(STUDY_CHANGES as readonly unknown[]).includes(change)) return null
    if (jobId !== undefined && (typeof jobId !== 'string' || !UUID_RE.test(jobId))) return null
    if (originTabId !== undefined && !isBoundedString(originTabId, 64)) return null
    // Display-only: a bad name is dropped rather than the event, which still has to refresh pages.
    const name = (submittedBy as { name?: unknown } | null | undefined)?.name

    return {
        type,
        studyId,
        change: change as StudyChange,
        ...(jobId ? { jobId } : {}),
        ...(isBoundedString(name, 500) ? { submittedBy: { name } } : {}),
        ...(isBoundedString(orgName, 500) ? { orgName } : {}),
        ...(originTabId ? { originTabId } : {}),
    }
}
