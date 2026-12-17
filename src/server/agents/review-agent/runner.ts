import logger from '@/lib/logger'
import { extractTextFromLexical } from '@/lib/lexical'
import { plural } from '@/lib/string'
import { generateAnalysis } from './agent'
import type { AnalysisReport, ReviewContent } from './types'
import { getConfigValue } from '@/server/config'
import { jobRound } from '@/server/db/queries'
import { fetchFileContents } from '@/server/storage'
import { generateDataSourcesContextString } from '@/server/utils'
import { getAgentContextString } from '@/lib/agent-context'
import { STUDY_REVIEW_GENERATION_DEADLINE_MS, STUDY_REVIEW_STALE_AFTER_MS } from '@/lib/study-review'
import { currentDb } from '@/server/request-context'

// Booleans are deliberately false so the UI renders red badges: a missing review must not look
// like a passing one.
const DISABLED_REPORT: AnalysisReport = {
    proposalSummary: 'Automated AI review did not run — CLAUDE_API_KEY is not configured for this environment.',
    codeExplanation: 'Manual review required.',
    alignmentCheck: {
        isAligned: false,
        findings: ['Automated review did not run for this submission.'],
    },
    complianceCheck: {
        isCompliant: false,
        findings: ['Automated review did not run for this submission.'],
    },
}

const MAX_FILE_SIZE_BYTES = 100_000
const MAX_FILE_COUNT = 10

export const PLACEHOLDER = '(none provided)'

type SkippedFile = { name: string; reason: string }

async function fetchCodeFiles(studyJobId: string) {
    const files = await currentDb()
        .selectFrom('studyJobFile')
        .select(['name', 'path'])
        .where('studyJobId', '=', studyJobId)
        .where('fileType', 'in', ['MAIN-CODE', 'SUPPLEMENTAL-CODE'])
        // Explicit, because sorting the enum column follows its declaration order (OTTER-812).
        .orderBy((eb) => eb('fileType', '=', 'MAIN-CODE'), 'desc')
        .orderBy('name', 'asc')
        .execute()

    const codeFiles: Record<string, string> = {}
    const skippedFiles: SkippedFile[] = files
        .slice(MAX_FILE_COUNT)
        .map((file) => ({ name: file.name, reason: `the review reads at most ${MAX_FILE_COUNT} files` }))

    for (const file of files.slice(0, MAX_FILE_COUNT)) {
        const blob = await fetchFileContents(file.path)
        if (blob.size > MAX_FILE_SIZE_BYTES) {
            logger.warn(`Skipping oversized file for study review`, { name: file.name, size: blob.size, studyJobId })
            skippedFiles.push({ name: file.name, reason: `larger than ${MAX_FILE_SIZE_BYTES / 1000} KB` })
            continue
        }
        codeFiles[file.name] = await blob.text()
    }
    return { codeFiles, skippedFiles }
}

// Written by us rather than asked of the model, so the reviewer always learns the summary is partial.
function withSkippedFilesNote(report: AnalysisReport, skippedFiles: SkippedFile[]): AnalysisReport {
    if (skippedFiles.length === 0) return report

    const list = skippedFiles.map((file) => `- \`${file.name}\`: ${file.reason}`).join('\n')
    const note = `**This summary does not cover ${plural(skippedFiles.length, 'submitted file')}:**\n\n${list}`
    return { ...report, codeExplanation: `${note}\n\n${report.codeExplanation}` }
}

function lexicalFieldToText(value: unknown): string {
    if (!value) return ''
    return extractTextFromLexical(typeof value === 'string' ? value : JSON.stringify(value))
}

async function assembleReviewContent(
    studyJobId: string,
): Promise<{ content: ReviewContent; agentContext: string; skippedFiles: SkippedFile[] } | null> {
    const job = await currentDb()
        .selectFrom('studyJob')
        .innerJoin('study', 'study.id', 'studyJob.studyId')
        .select([
            'studyJob.id as studyJobId',
            'study.orgId',
            'study.language',
            'study.projectSummary',
            'study.researchQuestions',
            'study.impact',
            'study.additionalNotes',
        ])
        .where('studyJob.id', '=', studyJobId)
        .executeTakeFirst()

    if (!job) {
        logger.warn(`Study job not found for review`, { studyJobId })
        return null
    }

    const proposalParts = [
        lexicalFieldToText(job.projectSummary),
        lexicalFieldToText(job.researchQuestions),
        lexicalFieldToText(job.impact),
        lexicalFieldToText(job.additionalNotes),
    ].filter((part) => part.trim().length > 0)

    const { codeFiles, skippedFiles } = await fetchCodeFiles(studyJobId)
    if (Object.keys(codeFiles).length === 0) {
        logger.warn(`No code files found for study review`, { studyJobId })
        return null
    }

    const dataDocs = await generateDataSourcesContextString(job.orgId)

    const agentContext = await getAgentContextString(currentDb(), { language: job.language, orgId: null })

    const content: ReviewContent = {
        proposal: proposalParts.join('\n\n') || PLACEHOLDER,
        codeFiles,
        referenceDocs: {
            // TODO: wire up org-level compliance requirements doc (schema TBD).
            requirements: PLACEHOLDER,
            // TODO: wire up BRC (Base Research Container) docs.
            brcDocs: PLACEHOLDER,
            dataDocs,
            // TODO: wire up "other" docs bucket (free-form org reference material).
            otherDocs: PLACEHOLDER,
        },
        // TODO: pass researcherTestResults once test-run output is captured per studyJob.
    }

    return { content, agentContext, skippedFiles }
}

// Marks the round as being generated and answers with the claim this run owns, or null if another
// run holds it. Nothing else serializes two runs of one round: a retry, a redelivered queue message
// and a leftover deferred run all reach here independently (OTTER-799). A report is never taken
// over, and a pending row only once it is old enough to be a run that died without recording
// anything.
async function claimRound(studyJobId: string, round: number): Promise<Date | null> {
    const startedAt = new Date()
    const staleBefore = new Date(startedAt.getTime() - STUDY_REVIEW_STALE_AFTER_MS)

    const claimed = await currentDb()
        .insertInto('studyReview')
        .values({ studyJobId, round, report: null, summaryFailedAt: null, summaryStartedAt: startedAt })
        .onConflict((oc) =>
            oc
                .columns(['studyJobId', 'round'])
                .doUpdateSet({ report: null, summaryFailedAt: null, summaryStartedAt: startedAt })
                .where((eb) =>
                    eb.or([
                        eb('studyReview.summaryFailedAt', 'is not', null),
                        eb.and([
                            eb('studyReview.report', 'is', null),
                            eb('studyReview.summaryStartedAt', '<', staleBefore),
                        ]),
                    ]),
                ),
        )
        .returning('id')
        .executeTakeFirst()

    return claimed == null ? null : startedAt
}

// Null for a job deleted (a study removed, a QA cleanup) after its review was queued.
async function currentRound(studyJobId: string): Promise<number | null> {
    const job = await currentDb().selectFrom('studyJob').select('round').where('id', '=', studyJobId).executeTakeFirst()
    return job?.round ?? null
}

export async function generateAndStoreStudyReview(studyJobId: string, round: number): Promise<void> {
    logger.info(`Generating study review`, { studyJobId, round })

    // Generation takes minutes, so the code it was started for can already have been replaced.
    // Checked again before each write, since the resubmit can also land mid-run (OTTER-779).
    if ((await currentRound(studyJobId)) !== round) {
        logger.info(`Study review round is no longer current, skipping`, { studyJobId, round })
        return
    }

    const claimedAt = await claimRound(studyJobId, round)
    if (claimedAt == null) {
        logger.info(`Study review already generated or in flight, skipping`, { studyJobId, round })
        return
    }

    try {
        await runStudyReview(studyJobId, round, claimedAt)
    } catch (error) {
        // A job deleted mid-run took its review with it, so the failure has nothing to report or
        // record, and its lookup used to throw "study job was not found" (MANAGEMENT-APP-1DV1).
        if ((await currentRound(studyJobId)) === null) {
            logger.info(`Study job was deleted during its review run, dropping the run`, { studyJobId, round })
            return
        }
        // Lets the reviewer-side poll tell "failed" from "still generating"; re-thrown so the
        // caller still reports it.
        await persistFailure(studyJobId, round, claimedAt)
        throw error
    }
}

async function runStudyReview(studyJobId: string, round: number, claimedAt: Date): Promise<void> {
    // Started before the secret and the content are fetched, not at the model call, so the whole run
    // is bounded and a slow S3 read cannot push it past the worker's own timeout, where it would end
    // with nothing recorded at all.
    const signal = AbortSignal.timeout(STUDY_REVIEW_GENERATION_DEADLINE_MS)

    const apiKey = await getConfigValue('CLAUDE_API_KEY', false)
    if (!apiKey) {
        logger.warn('CLAUDE_API_KEY not configured, writing disabled-review placeholder', { studyJobId })
        await persistReport(studyJobId, round, DISABLED_REPORT, claimedAt)
        return
    }

    const assembled = await assembleReviewContent(studyJobId)
    // The round is already claimed, so it has to be resolved here or it stays pending until the
    // stale threshold and the reviewer waits out a run that is not going to happen.
    if (!assembled) {
        await persistFailure(studyJobId, round, claimedAt)
        return
    }
    const { content, agentContext, skippedFiles } = assembled

    // TODO(chat): persist `messages` alongside `report` once chat follow-up lands.
    const { report } = await generateAnalysis({ apiKey, additionalContext: agentContext, signal }, content)

    await persistReport(studyJobId, round, withSkippedFilesNote(report, skippedFiles), claimedAt)
    logger.info(`Study review generated and stored`, {
        studyJobId,
        round,
        durationMs: Date.now() - claimedAt.getTime(),
    })
}

// A run that outlived its round describes code nobody is reviewing any more, so its result is
// dropped rather than stored (OTTER-779). Its claim stays behind on that round as the record of a
// run that produced nothing; only the current round's row is ever read back.
async function roundWasSuperseded(studyJobId: string, round: number): Promise<boolean> {
    if ((await jobRound(studyJobId, currentDb())) === round) return false
    logger.warn(`Discarding a study review for a superseded round`, { studyJobId, round })
    return true
}

// Both writes are fenced to the claim their run owns. Two runs of one round can overlap, and once a
// takeover has stamped a new summary_started_at the older run no longer has a row to write to, so it
// can neither publish a stale report nor fail a claim that belongs to its replacement (OTTER-799).
async function persistReport(
    studyJobId: string,
    round: number,
    report: AnalysisReport,
    claimedAt: Date,
): Promise<void> {
    if (await roundWasSuperseded(studyJobId, round)) return

    await currentDb()
        .insertInto('studyReview')
        .values({
            studyJobId,
            round,
            report: JSON.stringify(report),
            summaryFailedAt: null,
            summaryStartedAt: claimedAt,
        })
        .onConflict((oc) =>
            oc
                .columns(['studyJobId', 'round'])
                .doUpdateSet({ report: JSON.stringify(report), summaryFailedAt: null })
                .where('studyReview.summaryStartedAt', '=', claimedAt),
        )
        .execute()
}

async function persistFailure(studyJobId: string, round: number, claimedAt: Date): Promise<void> {
    if (await roundWasSuperseded(studyJobId, round)) return

    await currentDb()
        .insertInto('studyReview')
        .values({ studyJobId, round, report: null, summaryFailedAt: new Date(), summaryStartedAt: claimedAt })
        .onConflict((oc) =>
            oc
                .columns(['studyJobId', 'round'])
                .doUpdateSet({ report: null, summaryFailedAt: new Date() })
                // A report the reviewer is already reading is never replaced by a failure, even when
                // the run that lands it is the one holding the claim.
                .where((eb) =>
                    eb.and([eb('studyReview.summaryStartedAt', '=', claimedAt), eb('studyReview.report', 'is', null)]),
                ),
        )
        .execute()
}
