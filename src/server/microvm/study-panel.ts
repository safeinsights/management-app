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
    type StudyState,
} from '@/lib/study-screen'
import { studyCodeStateFor } from '@/server/study-code-gate'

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

async function latestFeedback(db: DBExecutor, studyId: string, reviewKind: StudyReviewCommentKind) {
    const decision = await db
        .selectFrom('studyReviewComment')
        .innerJoin('user as author', 'author.id', 'studyReviewComment.authorId')
        .select(['studyReviewComment.body', 'author.fullName as authorName'])
        .where('studyReviewComment.studyId', '=', studyId)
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
    const state = await studyCodeStateFor(db, studyId)
    if (!state) throw throwNotFound('study')()

    const params = { orgSlug: study.labSlug, studyId }
    const reviewKind = reviewThatOpenedRound(state)
    return {
        title: study.title ?? '',
        facts: [
            { label: 'Data Partner', value: study.dataPartner },
            { label: 'Programming language', value: languageLabels[study.language] },
        ],
        feedback: reviewKind ? await latestFeedback(db, studyId, reviewKind) : undefined,
        // A draft opens the IDE from its proposal page, to explore example data.
        studyPath: state.isDraft ? Routes.studyProposal(params) : Routes.studyView(params),
        submitPath: submitRoute(state)?.(params),
    }
}
