import type { Route } from 'next'
import { Routes } from '@/lib/routes'
import { UNTITLED_STUDY_TITLE } from '@/lib/string'
import type { PillId, StatusLabel } from '@/lib/status-labels'
import {
    awaitingFilesDecisionOnError,
    resolveDashboardAction,
    resolvePillId,
    resolvePillStatus,
    type StudyState,
} from '@/lib/study-screen'
import { isStudyUnread, lastActivityAt, rowStudyState, timeOf } from '@/lib/study-screen/dashboard-raw-state'
import { dataPartnerDisplayName, labDisplayName, pillOrgNamesFromRow } from './pill-context'
import type { Audience, StudyRow } from './types'

export const NOT_SUBMITTED = 'Not submitted'
export const NOT_REVIEWED = 'Not reviewed'

export type Attribution = {
    // null renders the stage placeholder (`Not submitted` / `Not reviewed`).
    name: string | null
    lines: string[]
}

export type RowModel = {
    id: string
    title: string
    href: Route
    lastActivityAt: Date
    submittedTo: string | null
    submittedFrom: string | null
    belongsTo: string | null
    submittedBy: Attribution
    reviewedBy: Attribution
    status: StatusLabel
    isUnread: boolean
    canDeleteDraft: boolean
    study: StudyRow
}

type Stage = { name: string | null | undefined; at: Date | string | null | undefined }

const newestStage = (stages: Stage[]): Stage | null =>
    stages.reduce<Stage | null>((newest, stage) => {
        const at = timeOf(stage.at)
        if (!stage.name || at === null) return newest
        return newest && (timeOf(newest.at) ?? 0) >= at ? newest : stage
    }, null)

// The finalize audit row and resubmission notes are the only record of who submitted the proposal;
// a submitted study with neither falls back to its creator.
const proposalSubmission = (study: StudyRow): Stage => {
    const recorded = newestStage([
        { name: study.proposalAuditName, at: study.proposalAuditAt },
        { name: study.proposalResubmitterName, at: study.proposalResubmittedAt },
    ])
    if (recorded) return recorded
    if (study.status === 'DRAFT') return { name: null, at: null }
    return { name: study.createdBy, at: study.submittedAt ?? study.createdAt }
}

// Proposal decisions made before REVIEWER-FEEDBACK rows existed left only study.reviewer_id, and every
// later code or outputs decision overwrites it, so it names the proposal reviewer only when neither exists.
const proposalReview = (study: StudyRow): Stage => {
    if (study.proposalReviewerName) return { name: study.proposalReviewerName, at: study.proposalReviewedAt }
    const decidedAt = study.approvedAt ?? study.rejectedAt
    if (!decidedAt || study.codeReviewerName || study.outputsReviewerName) return { name: null, at: null }
    return { name: study.reviewerName, at: decidedAt }
}

type StageLabel = 'Proposal' | 'Code' | 'Outputs'

// While a stage awaits its submission or decision, earlier rounds' actors are not credited for it or later stages.
const AWAITING_SUBMISSION: Partial<Record<PillId, StageLabel>> = { 'proposal-draft': 'Proposal', 'code-draft': 'Code' }
const AWAITING_REVIEW: Partial<Record<PillId, StageLabel>> = {
    'proposal-needs-review': 'Proposal',
    'code-needs-review': 'Code',
    'outputs-need-review': 'Outputs',
}

// The reviewer's Code errored badge outlives their decision, so the errored triage is read from the state.
const awaitingReview = (state: StudyState): StageLabel | undefined =>
    awaitingFilesDecisionOnError(state) ? 'Outputs' : AWAITING_REVIEW[resolvePillId('reviewer', state)]

const attribution = (
    stages: Array<[label: StageLabel, stage: Stage]>,
    placeholder: string,
    awaiting: StageLabel | undefined,
): Attribution => {
    const from = awaiting ? stages.findIndex(([label]) => label === awaiting) : stages.length
    return {
        name: awaiting ? null : (newestStage(stages.map(([, stage]) => stage))?.name ?? null),
        lines: stages.map(([label, stage], i) => `${label}: ${(i < from && stage.name) || placeholder}`),
    }
}

// The researcher link and the draft bin come from the same dashboard rule (docs/study-screens-logic.md,
// Stage 3).
const rowLink = (study: StudyRow, state: StudyState, audience: Audience, orgSlug: string, userId?: string) => {
    if (audience === 'reviewer') {
        return {
            href: Routes.studyReview({ orgSlug: study.orgSlug || orgSlug, studyId: study.id }),
            canDeleteDraft: false,
        }
    }
    const action = resolveDashboardAction('researcher', state, {
        orgSlug: study.submittedByOrgSlug || orgSlug,
        studyId: study.id,
    })
    return {
        href: action.href,
        canDeleteDraft: action.secondaryAction === 'delete-draft' && !!userId && userId === study.researcherId,
    }
}

// One projection per row, so the sort key, the rendered cell and the title link cannot disagree.
export function buildRowModel(
    study: StudyRow,
    audience: Audience,
    { orgSlug, userId }: { orgSlug: string; userId?: string },
): RowModel {
    const state = rowStudyState(study)
    const { href, canDeleteDraft } = rowLink(study, state, audience, orgSlug, userId)
    return {
        id: study.id,
        title: study.title?.trim() || UNTITLED_STUDY_TITLE,
        href,
        lastActivityAt: lastActivityAt(study, audience),
        submittedTo: study.status === 'DRAFT' ? null : dataPartnerDisplayName(study),
        submittedFrom: labDisplayName(study),
        belongsTo: audience === 'researcher' ? labDisplayName(study) : dataPartnerDisplayName(study),
        submittedBy: attribution(
            [
                ['Proposal', proposalSubmission(study)],
                ['Code', { name: study.codeSubmitterName, at: study.codeSubmittedAt }],
            ],
            NOT_SUBMITTED,
            AWAITING_SUBMISSION[resolvePillId('researcher', state)],
        ),
        reviewedBy: attribution(
            [
                ['Proposal', proposalReview(study)],
                ['Code', { name: study.codeReviewerName, at: study.codeReviewedAt }],
                ['Outputs', { name: study.outputsReviewerName, at: study.outputsReviewedAt }],
            ],
            NOT_REVIEWED,
            awaitingReview(state),
        ),
        status: resolvePillStatus(audience, state, pillOrgNamesFromRow(study)),
        isUnread: isStudyUnread(study, audience),
        canDeleteDraft,
        study,
    }
}
