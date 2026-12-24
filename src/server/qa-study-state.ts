// Drives a study and its latest job to an arbitrary status without running the enclave. Runs on
// production like the rest of /api/qa, so every study must clear findQaStudy's email guard.
import { type Kysely } from 'kysely'
import { type DB, type StudyJobStatus, type StudyStatus, type FileType } from '@/database/types'
import { ResultsWriter } from 'si-encryption/job-results/writer'
import { getReviewerPublicKeysForJob } from '@/server/db/queries'
import { getOrCreateCurrentRoundJob } from '@/server/db/mutations'
import {
    deleteDiscardedScanLogObjects,
    discardStaleScanLogRows,
    storeStudyEncryptedLogFile,
    storeStudyEncryptedResultsFile,
} from '@/server/storage'
import { QaCleanupNotFoundError } from '@/server/qa-cleanup'
import { QaInvalidRequestError } from '@/server/qa-provision'
import { currentSides, syncFusionRuns } from '@/server/fusion/runs'
import { transitionJob } from '@/server/job-transitions'
import { withTransaction } from '@/server/request-context'
import { notifyStudyChanged } from '@/server/study-events'

export const QA_FILE_KEYS = {
    result: 'ENCRYPTED-RESULT',
    log: 'ENCRYPTED-CODE-RUN-LOG',
} as const satisfies Record<string, FileType>

export type QaFileKey = keyof typeof QA_FILE_KEYS

export type QaStudyStateUpdate = {
    studyStatus?: StudyStatus
    jobStatus?: StudyJobStatus
    files?: Partial<Record<QaFileKey, File>>
}

export type QaStudyStateResult = {
    studyId: string
    studyJobId: string | null
    jobCreated: boolean
    studyStatus: StudyStatus
    jobStatus: StudyJobStatus | null
    files: { key: QaFileKey; fileType: FileType; name: string }[]
}

// An org with no enrolled keys cannot produce a readable artifact, so that is a 400.
async function encryptForReviewers(file: File, storedName: string, jobId: string) {
    const recipients = await getReviewerPublicKeysForJob(jobId)
    if (recipients.length === 0) {
        throw new QaInvalidRequestError(
            'reviewing org has no public keys enrolled; set one via PATCH /api/qa/users/{idOrEmail} before attaching files',
        )
    }

    const writer = new ResultsWriter(recipients, { jobId })
    await writer.addFile(file.name || storedName, await file.arrayBuffer())
    const zipBlob = await writer.generate()

    return new File([zipBlob], storedName, { type: 'application/zip' })
}

// Reuses the storage helpers the enclave upload calls, so the layout matches a real run.
async function storeArtifact(
    db: Kysely<DB>,
    info: { orgSlug: string; studyId: string; studyJobId: string; orgId: string },
    key: QaFileKey,
    file: File,
) {
    const fileType = QA_FILE_KEYS[key]
    const jobInfo = { orgSlug: info.orgSlug, studyId: info.studyId, studyJobId: info.studyJobId }

    if (key === 'result') {
        const encrypted = await encryptForReviewers(file, 'encrypted-results.zip', info.studyJobId)
        await storeStudyEncryptedResultsFile(jobInfo, encrypted)
    } else {
        const encrypted = await encryptForReviewers(file, 'encrypted-logs.zip', info.studyJobId)
        await storeStudyEncryptedLogFile(jobInfo, encrypted, fileType)
    }

    return { key, fileType, name: file.name }
}

// No enclave runs a QA study, so the sources of a fusion study follow the study's own job.
async function moveFusionSources(db: Kysely<DB>, studyId: string, status: StudyJobStatus) {
    for (const { role, job } of await currentSides(db, studyId)) {
        if (role === 'source' && job) await transitionJob(db, job.id, status, { actor: 'qa' })
    }
    await syncFusionRuns(db, studyId)
}

// Omitted fields are untouched. Files are stored before the job status is appended, so
// RUN-COMPLETE never precedes its results. The caller must have resolved the study via findQaStudy.
export async function setQaStudyState(
    db: Kysely<DB>,
    study: { studyId: string; orgSlug: string },
    update: QaStudyStateUpdate,
): Promise<QaStudyStateResult> {
    const row = await db
        .selectFrom('study')
        .select(['id', 'status', 'orgId'])
        .where('id', '=', study.studyId)
        .executeTakeFirst()
    if (!row) throw new QaCleanupNotFoundError(`study ${study.studyId} not found`)

    const requestedFiles = Object.entries(update.files ?? {}).filter(([, file]) => file) as [QaFileKey, File][]
    const needsJob = requestedFiles.length > 0 || Boolean(update.jobStatus)

    // A freshly created QA study legitimately has no job; open one only when there is something
    // job-scoped to attach.
    let studyJobId: string | null = null
    let jobCreated = false
    if (needsJob) {
        const job = await getOrCreateCurrentRoundJob(db, study.studyId)
        studyJobId = job.id
        jobCreated = job.created
    }

    const files: QaStudyStateResult['files'] = []
    if (studyJobId) {
        for (const [key, file] of requestedFiles) {
            files.push(
                await storeArtifact(
                    db,
                    { orgSlug: study.orgSlug, studyId: study.studyId, studyJobId, orgId: row.orgId },
                    key,
                    file,
                ),
            )
        }
    }

    // The qa actor may make any move, but still through the transition table, so the log replays.
    if (update.jobStatus && studyJobId) {
        // The real submission path clears the scan log alongside the status row, and the panel
        // relies on that: the log carries no round, so QA would otherwise keep the previous
        // verdict. The summary needs no clearing, being scoped to its round (OTTER-779).
        if (update.jobStatus === 'CODE-SUBMITTED') {
            const discarded = await discardStaleScanLogRows(studyJobId, db)
            await deleteDiscardedScanLogObjects(discarded)
        }
        await transitionJob(db, studyJobId, update.jobStatus, { actor: 'qa' })
        await moveFusionSources(db, study.studyId, update.jobStatus)
    }

    let studyStatus = row.status
    if (update.studyStatus) {
        const studyStatusTo = update.studyStatus
        // One transaction, so open pages hear of the status only once it commits.
        const updated = await withTransaction(db, async (trx) => {
            const row = await trx
                .updateTable('study')
                .set({ status: studyStatusTo, lastUpdatedAt: new Date() })
                .where('id', '=', study.studyId)
                .returning(['status'])
                .executeTakeFirstOrThrow()
            await notifyStudyChanged(trx, { studyId: study.studyId, change: 'study-status' })
            return row
        })
        studyStatus = updated.status
    }

    return {
        studyId: study.studyId,
        studyJobId,
        jobCreated,
        studyStatus,
        jobStatus: update.jobStatus ?? null,
        files,
    }
}
