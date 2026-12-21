import type { PillId } from '@/lib/status-labels'
import type { StudyRow } from './dashboard-row.types'
import { resolvePillId } from './pill'
import { projectStudyState } from './state'
import type { RawStudyState, StudyRole, StudyState } from './state.types'

// Diverging from /view's latest-*submitted*-job projection is deliberate: the dashboard tracks
// the current round. Do not "fix" it to mirror /view.
export function dashboardRawStateFromRow(study: StudyRow): RawStudyState {
    const { latestStudyJobRound: round, latestStudyJobCurrentStatus: currentStatus } = study
    const job =
        study.jobStatusChanges.length > 0 && round !== null && currentStatus !== null
            ? {
                  id: '0',
                  round,
                  currentStatus,
                  statusChanges: study.jobStatusChanges.map((c) => ({ status: c.status })),
              }
            : null
    return {
        status: study.status,
        approvedAt: null,
        rejectedAt: null,
        researcherAgreementsAckedAt: study.researcherAgreementsAckedAt,
        reviewerAgreementsAckedAt: null,
        proposalResubmissionNoteDraft: null,
        codeResubmissionNoteDraft: null,
        // The collaborative document covers Step 2 edits no flush wrote to the columns (OTTER-572).
        piUserId: study.piUserId,
        datasets: study.datasets,
        researchQuestions: study.researchQuestions,
        projectSummary: study.projectSummary,
        impact: study.impact,
        additionalNotes: study.additionalNotes,
        hasStep2CollabDoc: !!study.hasStep2CollabDoc,
        jobs: job ? [job] : [],
        outputsReviewTurn: study.outputsReviewTurn,
    }
}

// One projection per row, so the badge, the row highlight and the action link cannot disagree about
// what the row is.
export const rowStudyState = (study: StudyRow): StudyState => projectStudyState(dashboardRawStateFromRow(study))

type TimedChange = StudyRow['jobStatusChanges'][number]

const badgeAfter = (study: StudyRow, changes: TimedChange[], audience: StudyRole): PillId =>
    resolvePillId(audience, projectStudyState(dashboardRawStateFromRow({ ...study, jobStatusChanges: changes })))

// Replays the latest job's history through the badge rules, so each role's Last updated moves only
// when its own badge does (OTTER-617). Rows from one transaction share a timestamp and have no
// reliable order, so each timestamp is one step.
export function lastBadgeChangeAt(study: StudyRow, audience: StudyRole): Date | null {
    const timed = study.jobStatusChanges.map((change) => ({
        change,
        at: change.createdAt ? new Date(change.createdAt).getTime() : NaN,
    }))
    if (timed.length === 0 || timed.some(({ at }) => Number.isNaN(at))) return null

    const steps = [...new Set(timed.map(({ at }) => at))].sort((a, b) => a - b)
    let previous = badgeAfter(study, [], audience)
    let changedAt: number | null = null
    for (const step of steps) {
        const badge = badgeAfter(
            study,
            timed.filter(({ at }) => at <= step).map(({ change }) => change),
            audience,
        )
        if (badge !== previous) changedAt = step
        previous = badge
    }
    return changedAt === null ? null : new Date(changedAt)
}

export const timeOf = (at: Date | string | null | undefined) => (at ? new Date(at).getTime() : null)

export const newestDate = (...dates: Array<Date | string | null | undefined>): Date =>
    new Date(Math.max(...dates.map((date) => timeOf(date) ?? 0)))

// The Last updated column's value. The unread dot compares against this same value, so the dot and
// the date shown beside it never disagree (OTTER-838).
export const lastActivityAt = (study: StudyRow, audience: StudyRole): Date =>
    newestDate(study.lastUpdatedAt, lastBadgeChangeAt(study, audience), study.ownEditsAt)

// Never opened counts as unread: a study the person has not seen is new to them.
export const isStudyUnread = (study: StudyRow, audience: StudyRole): boolean =>
    !study.lastOpenedAt || lastActivityAt(study, audience).getTime() > new Date(study.lastOpenedAt).getTime()
