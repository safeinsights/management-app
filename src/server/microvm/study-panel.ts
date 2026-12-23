import { type DBExecutor } from '@/database'
import type { StudyReviewCommentKind } from '@/database/types'
import { throwNotFound } from '@/lib/errors'
import { languageLabels } from '@/lib/languages'
import { lexicalToText } from '@/lib/lexical'
import { Routes } from '@/lib/routes'
import {
    canResearcherResubmitCode,
    canResearcherSubmitCodeForReview,
    isOutputsDecided,
    latestJob,
    projectStudyState,
    type StudyState,
} from '@/lib/study-screen'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'

/** What the IDE's study panel shows (iac management-app/microvm/image/si-study/README.md). */
export type StudyPanel = {
    title: string
    facts: Array<{ label: string; value: string }>
    feedback?: { title: string; by: string; text: string }
    studyPath: string
    submitPath?: string
}

/** The review whose decision opened this round of code, if one did. */
function reviewThatOpenedRound(state: StudyState): StudyReviewCommentKind | null {
    if (isOutputsDecided(state)) return 'RESULTS'
    return canResearcherResubmitCode(state) ? 'CODE' : null
}

// By job, not by study: a decision can have no comment, and an older run's comment is not about this one.
async function feedbackOnJob(db: DBExecutor, studyJobId: string, reviewKind: StudyReviewCommentKind) {
    const decision = await db
        .selectFrom('studyReviewComment')
        .innerJoin('user as author', 'author.id', 'studyReviewComment.authorId')
        .select(['studyReviewComment.body', 'author.fullName as authorName'])
        .where('studyReviewComment.studyJobId', '=', studyJobId)
        .where('studyReviewComment.reviewKind', '=', reviewKind)
        .where('studyReviewComment.entryType', '=', 'DECISION')
        .orderBy('studyReviewComment.createdAt', 'desc')
        .orderBy('studyReviewComment.id', 'desc')
        .executeTakeFirst()
    if (!decision) return undefined

    const { body, authorName } = decision
    const text = lexicalToText(typeof body === 'string' ? body : JSON.stringify(body)).trim()
    return text ? { title: 'Reviewer feedback', by: authorName, text } : undefined
}

function submitRoute(state: StudyState) {
    if (canResearcherResubmitCode(state)) return Routes.studyResubmit
    return canResearcherSubmitCodeForReview(state) ? Routes.studyCode : null
}

export async function studyPanel(studyId: string, db: DBExecutor): Promise<StudyPanel> {
    const study = await db
        .selectFrom('study')
        .innerJoin('org', 'org.id', 'study.orgId')
        .innerJoin('org as lab', 'lab.id', 'study.submittedByOrgId')
        .select(['study.title', 'study.language', 'org.name as dataPartner', 'lab.slug as labSlug'])
        .where('study.id', '=', studyId)
        .executeTakeFirstOrThrow(throwNotFound('study'))
    const raw = await rawStudyStateForStudy(studyId, db)
    if (!raw) throw throwNotFound('study')()

    const state = projectStudyState(raw)
    const decidedJob = latestJob(raw.jobs)
    const params = { orgSlug: study.labSlug, studyId }
    const reviewKind = reviewThatOpenedRound(state)
    return {
        title: study.title ?? '',
        facts: [
            { label: 'Data Partner', value: study.dataPartner },
            { label: 'Programming language', value: languageLabels[study.language] },
        ],
        feedback: reviewKind && decidedJob ? await feedbackOnJob(db, decidedJob.id, reviewKind) : undefined,
        // /edit still opens when the proposal is submitted while the IDE runs. /proposal would be not found.
        studyPath: state.isDraft ? Routes.studyEdit(params) : Routes.studyView(params),
        submitPath: submitRoute(state)?.(params),
    }
}
