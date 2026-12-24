import { type Expression, sql } from 'kysely'
import { type DBExecutor, jsonArrayFrom } from '@/database'
import { throwNotFound } from '@/lib/errors'
import { currentDb } from '@/server/request-context'
import { isResearcherFacingJob, isReviewerFacingJob, researcherFacingRank } from '@/server/db/latest-job'
import { hasStep2CollabDocSql } from '@/server/db/step2-collab-doc'
import { StudyJobStatus, StudyReviewCommentEntryType, StudyReviewCommentKind } from '@/database/types'
import { CODE_DECISION_JOB_STATUSES, ROUND_CLOSING_JOB_STATUSES } from '@/lib/study-job-status'

// A study id, or a reference to the outer query's study.id for a correlated subquery.
type StudyIdOperand = string | Expression<string>

const nextReviewCommentVersion = async (
    db: DBExecutor,
    studyId: string,
    reviewKind: StudyReviewCommentKind,
    entryType: StudyReviewCommentEntryType,
): Promise<number> => {
    const row = await db
        .selectFrom('studyReviewComment')
        .where('studyId', '=', studyId)
        .where('reviewKind', '=', reviewKind)
        .where('entryType', '=', entryType)
        .select((eb) => eb.fn.countAll().as('count'))
        .executeTakeFirst()
    return Number(row?.count ?? 0) + 1
}

// Outputs reviews run on their own sequence: a study can be on code round 3 and still be on its
// first outputs decision, which used to label that decision v3.0 (OTTER-766). Counts the decisions
// rather than FILES-* rows, because older rejections wrote the status with no comment and counting
// them would leave the first visible entry labeled v2.0 with no v1.0 anywhere.
// Count and insert are separate, and the unique constraint backing them is per job, so a caller that
// writes the counted round must lock the study row first (see submitOutputsDecisionAction).
export const outputsDecisionVersion = (studyId: string, db: DBExecutor): Promise<number> =>
    nextReviewCommentVersion(db, studyId, 'RESULTS', 'DECISION')

export const fetchStudyMainCodeFileName = async (studyId: string, db: DBExecutor): Promise<string | null> => {
    const study = await db.selectFrom('study').select('mainCodeFileName').where('id', '=', studyId).executeTakeFirst()
    return study?.mainCodeFileName ?? null
}

// max(version) rather than ordering by createdAt so simultaneous reviewer submissions cannot
// tie-break wrong.
export const currentReviewVersion = async (studyId: string): Promise<number> => {
    const row = await currentDb()
        .selectFrom('studyProposalComment')
        .select((eb) => eb.fn.max('version').as('version'))
        .where('studyId', '=', studyId)
        .executeTakeFirst()
    return row?.version ?? 1
}

export const upcomingResubmissionNoteVersion = async (studyId: string): Promise<number> =>
    (await currentReviewVersion(studyId)) + 1

// Mirrors isCodeResubmissionNoteRoundOpen in services/editor/auth.ts: both count the same rows.
export const upcomingCodeResubmissionNoteVersion = (studyId: string): Promise<number> =>
    nextReviewCommentVersion(currentDb(), studyId, 'CODE', 'RESUBMISSION-NOTE')

// Which Data Partner each proposal decision of a fusion study is from, oldest first.
const fusionProposalDeciders = (studyId: string) =>
    currentDb()
        .selectFrom('fusionReviewDecision')
        .innerJoin('org', 'org.id', 'fusionReviewDecision.orgId')
        .select(['fusionReviewDecision.round', 'fusionReviewDecision.decidedByUserId as userId', 'org.name as orgName'])
        .where('fusionReviewDecision.studyId', '=', studyId)
        .where('fusionReviewDecision.stage', '=', 'PROPOSAL')
        .orderBy('fusionReviewDecision.decidedAt', 'asc')
        .orderBy('fusionReviewDecision.id', 'asc')
        .execute()

export const getProposalFeedbackForStudy = async (studyId: string) => {
    const rows = await currentDb()
        .selectFrom('studyProposalComment')
        .innerJoin('user as author', 'author.id', 'studyProposalComment.authorId')
        .select([
            'studyProposalComment.id',
            'studyProposalComment.authorId',
            'studyProposalComment.authorRole',
            'studyProposalComment.entryType',
            'studyProposalComment.decision',
            'studyProposalComment.body',
            'studyProposalComment.createdAt',
            'studyProposalComment.version',
            'author.fullName as authorName',
        ])
        .where('studyProposalComment.studyId', '=', studyId)
        .orderBy('studyProposalComment.createdAt', 'desc')
        .orderBy('studyProposalComment.id', 'desc')
        .execute()

    // A comment does not record its organization. Each decision writes one comment, so a reviewer's
    // comments in a round pair off with that reviewer's decisions in the order they were made.
    const deciders = await fusionProposalDeciders(studyId)
    const orgNameOf = new Map<string, string>()
    for (const row of [...rows].reverse()) {
        if (row.entryType !== 'REVIEWER-FEEDBACK') continue
        const at = deciders.findIndex((d) => d.round === row.version && d.userId === row.authorId)
        if (at >= 0) orgNameOf.set(row.id, deciders.splice(at, 1)[0].orgName)
    }
    return rows.map((row) => ({ ...row, orgName: orgNameOf.get(row.id) ?? null }))
}

// Users who wrote one of `statuses` on any job of the study; enclave run statuses have no user.
function jobStatusUserIds(db: DBExecutor, studyId: StudyIdOperand, statuses: readonly StudyJobStatus[]) {
    return db
        .selectFrom('jobStatusChange')
        .innerJoin('studyJob', 'studyJob.id', 'jobStatusChange.studyJobId')
        .select((eb) => eb.ref('jobStatusChange.userId').$notNull().as('userId'))
        .where('studyJob.studyId', '=', studyId)
        .where('jobStatusChange.status', 'in', statuses)
        .where('jobStatusChange.userId', 'is not', null)
}

// The lab members on a study, shared by My studies and the lab emails: the creator, the PI, and anyone who
// submitted a version of the proposal or, with withCodeSubmitters, the code. A PI without an account is left out.
export function studyLabMemberIds(db: DBExecutor, studyId: StudyIdOperand, { withCodeSubmitters = true } = {}) {
    // researcherId is only the draft's creator. Any lab member can submit or re-finalize it, recorded only
    // by onStudyProposalSubmitted's CREATED audit row; an edit-and-resubmit is recorded only by its note's author.
    // Aliased so a correlated `study.id` still names the outer row, not this one.
    const proposalMembers = db
        .selectFrom('study as memberStudy')
        .select('memberStudy.researcherId as userId')
        .where('memberStudy.id', '=', studyId)
        .union(
            db
                .selectFrom('study as memberStudy')
                .select((eb) => eb.ref('memberStudy.piUserId').$notNull().as('userId'))
                .where('memberStudy.id', '=', studyId)
                .where('memberStudy.piUserId', 'is not', null),
        )
        .union(
            db
                .selectFrom('audit')
                .select('userId')
                .where('recordType', '=', 'STUDY')
                .where('recordId', '=', studyId)
                .where('eventType', '=', 'CREATED'),
        )
        .union(
            db
                .selectFrom('studyProposalComment')
                .select('authorId as userId')
                .where('studyId', '=', studyId)
                .where('entryType', '=', 'RESUBMISSION-NOTE'),
        )
    return withCodeSubmitters
        ? proposalMembers.union(jobStatusUserIds(db, studyId, ['CODE-SUBMITTED']))
        : proposalMembers
}

// Everyone who decided on a version of the proposal, plus the code and outputs deciders when asked,
// shared by My studies and the Data Partner emails. Code decisions come from job statuses because
// studyReviewComment has no rows for decisions made before it existed.
export function studyDeciderIds(
    db: DBExecutor,
    studyId: StudyIdOperand,
    { withCodeDeciders = true, withOutputsDeciders = true } = {},
) {
    let deciders = db
        .selectFrom('studyProposalComment')
        .select('authorId as userId')
        .where('studyId', '=', studyId)
        .where('entryType', '=', 'REVIEWER-FEEDBACK')
        .where('decision', 'is not', null)
    if (withCodeDeciders) {
        deciders = deciders.union(jobStatusUserIds(db, studyId, CODE_DECISION_JOB_STATUSES))
    }
    if (withOutputsDeciders) {
        deciders = deciders.union(jobStatusUserIds(db, studyId, ROUND_CLOSING_JOB_STATUSES))
    }
    return deciders
}

// Some callers come from the API, which lacks a user; do not use siUser inside this.
export const getStudyAndOrgDisplayInfo = async (studyId: string) => {
    const res = await currentDb()
        .selectFrom('study')
        .innerJoin('user as researcher', 'study.researcherId', 'researcher.id')
        .leftJoin('user as reviewer', 'study.reviewerId', 'reviewer.id')
        .innerJoin('org', 'org.id', 'study.orgId')
        .innerJoin('org as lab', 'lab.id', 'study.submittedByOrgId')
        .select([
            'study.orgId',
            'study.researcherId',
            'study.piUserId',
            'study.title',
            'study.isTestStudy',
            'reviewer.email as reviewerEmail',
            'reviewer.fullName as reviewerFullName',
            'researcher.email as researcherEmail',
            'researcher.fullName as researcherFullName',
            'org.slug as orgSlug',
            'org.name as orgName',
            // Lab-audience emails link through the lab's slug; `orgSlug` is the Data Partner's.
            'lab.slug as labSlug',
            'lab.name as labName',
            'study.createdAt',
            'study.submittedAt',
        ])
        .where('study.id', '=', studyId)
        .executeTakeFirstOrThrow(() => new Error('Study & Org not found'))

    if (!res) throw new Error('Study & Org not found')

    return res
}

const studyInfoQuery = (studyId: string) =>
    currentDb()
        .selectFrom('study')
        .innerJoin('org', 'org.id', 'study.orgId')
        .select([
            'study.id as studyId',
            'orgId',
            'org.slug as orgSlug',
            'study.researcherId',
            'study.status',
            'study.submittedByOrgId',
            // This output is the ability subject: a column added here becomes a CASL condition input (MA-6).
        ])
        .where('study.id', '=', studyId)

type StudyInfo = Awaited<ReturnType<ReturnType<typeof studyInfoQuery>['executeTakeFirstOrThrow']>>

export async function getInfoForStudyId(studyId: string, throwIfNotFound?: true): Promise<StudyInfo>
export async function getInfoForStudyId(studyId: string, throwIfNotFound: false): Promise<StudyInfo | undefined>
export async function getInfoForStudyId(studyId: string, throwIfNotFound = true): Promise<StudyInfo | undefined> {
    const query = studyInfoQuery(studyId)
    return throwIfNotFound
        ? await query.executeTakeFirstOrThrow(throwNotFound('study'))
        : await query.executeTakeFirst()
}

// Soft-delete applies to DRAFTs only and is scoped to dashboard listings; direct reads by id stay
// lifecycle-agnostic, so stale editor tabs and bookmarked URLs remain a known gap.
// `researcherFacing` follows the source of a fusion study that holds it up, as the researcher's pages do.
// `reviewerOrgIds` follows a source's own job for the Data Partners that are sources of a fusion study.
export function fetchStudyQuery(
    db: DBExecutor,
    { researcherFacing = false, reviewerOrgIds = [] }: { researcherFacing?: boolean; reviewerOrgIds?: string[] } = {},
) {
    const isFollowedJob = researcherFacing ? isResearcherFacingJob : isReviewerFacingJob(reviewerOrgIds)
    return db
        .selectFrom('study')
        .where('study.deletedAt', 'is', null)
        .leftJoin(
            (eb) =>
                eb
                    .selectFrom('studyJob')
                    .select(['studyJob.studyId', 'studyJob.id as jobId', 'studyJob.createdAt as studyJobCreatedAt'])
                    .select(['studyJob.round as jobRound', 'studyJob.currentStatus as jobCurrentStatus'])
                    .select('studyJob.sourceOrgId')
                    .where(isFollowedJob)
                    .distinctOn('studyId')
                    .orderBy('studyId')
                    .orderBy(researcherFacingRank, 'desc')
                    // The same rule as latestJobQuery: the study's own jobs, highest round, then newest id.
                    .orderBy('studyJob.round', 'desc')
                    .orderBy('studyJob.id', 'desc')
                    .as('latestStudyJob'),
            (join) => join.onRef('latestStudyJob.studyId', '=', 'study.id'),
        )
        .select((eb) => [
            jsonArrayFrom(
                eb
                    .selectFrom('jobStatusChange')
                    .select(['jobStatusChange.status', 'jobStatusChange.userId', 'jobStatusChange.createdAt'])
                    .whereRef('jobStatusChange.studyJobId', '=', 'latestStudyJob.jobId')
                    .orderBy('studyJobId')
                    .orderBy('createdAt', 'desc')
                    .orderBy('jobStatusChange.id', 'desc'),
            ).as('jobStatusChanges'),
            jsonArrayFrom(
                eb
                    .selectFrom('orgDataSource')
                    .select(['orgDataSource.id', 'orgDataSource.name'])
                    .where(sql<boolean>`"org_data_source"."id"::text = ANY("study"."datasets")`),
            ).as('orgDataSources'),
        ])
        .innerJoin('user as researcher', (join) => join.onRef('study.researcherId', '=', 'researcher.id'))
        .leftJoin('user as reviewer', (join) => join.onRef('study.reviewerId', '=', 'reviewer.id'))
        .select([
            'study.id',
            'study.approvedAt',
            'study.rejectedAt',
            'study.containerLocation',
            'study.createdAt',
            'study.submittedAt',
            'study.lastUpdatedAt',
            'study.datasets',
            'study.dataSources',
            'study.irbProtocols',
            'study.orgId',
            'study.submittedByOrgId',
            'study.outputMimeType',
            'study.piName',
            'study.piUserId',
            'study.reviewerId',
            'study.researcherId',
            'study.researchQuestions',
            'study.projectSummary',
            'study.impact',
            'study.additionalNotes',
            'study.status',
            'study.title',
            'study.isTestStudy',
            'study.researcherAgreementsAckedAt',
            'study.reviewerAgreementsAckedAt',
            'study.codeResubmissionNoteDraft',
            'study.proposalResubmissionNoteDraft',
            'researcher.fullName as createdBy',
            'reviewer.fullName as reviewerName',
            'latestStudyJob.jobId as latestStudyJobId',
            'latestStudyJob.jobRound as latestStudyJobRound',
            'latestStudyJob.jobCurrentStatus as latestStudyJobCurrentStatus',
        ])
        .select(hasStep2CollabDocSql.as('hasStep2CollabDoc'))
        .orderBy('study.lastUpdatedAt', 'desc')
}
