import { z } from 'zod'
import type { FileType } from '@/database/types'
import { lockJobState } from '@/database/job-status-writer'
import { NotFoundError, throwNotFound } from '@/lib/errors'
import logger from '@/lib/logger'
import { pathForJobScanArtifacts, pathForStudyJobCode } from '@/lib/paths'
import type { MinimalJobInfo } from '@/lib/types'
import { s3BucketName, storeS3File, withS3Prefix } from '@/server/aws'
import { encryptAndStoreLog } from '@/server/encrypt-and-store-log'
import { JobTransitionRefusedError, transitionJob } from '@/server/job-transitions'
import { jobOrgId } from '@/server/db/latest-job'
import { currentDb, withTransaction } from '@/server/request-context'
import { RulesetStoreNotConfigured, semgrepRulesetConfig } from '@/server/semgrep-rulesets/config'
import { invokeScan } from '@/server/semgrep-rulesets/runner'
import { readPublished } from '@/server/semgrep-rulesets/store'
import { storeStudyLogFile } from '@/server/storage'

export type JobScanReport = {
    jobId: string
    status: 'CODE-SUBMITTED' | 'CODE-SCANNED' | 'JOB-ERRORED'
    // The round whose code was scanned (OTTER-779).
    round: number
    plaintextLog?: string
    // Only a runner scan has these; the CodeBuild scanner's rules had no version.
    rulesetVersion?: string
    semgrepJson?: string | null
}

const LOG_FILE_TYPES: Partial<Record<string, { encrypted: FileType; plaintext: FileType }>> = {
    'JOB-ERRORED': { encrypted: 'ENCRYPTED-PACKAGING-ERROR-LOG', plaintext: 'PACKAGING-ERROR-LOG' },
    'CODE-SCANNED': { encrypted: 'ENCRYPTED-SECURITY-SCAN-LOG', plaintext: 'SECURITY-SCAN-LOG' },
}

async function findScanJob(jobId: string) {
    return await currentDb()
        .selectFrom('studyJob')
        .innerJoin('study', 'study.id', 'studyJob.studyId')
        .innerJoin('org', (join) => join.on('org.id', '=', jobOrgId))
        .where('studyJob.id', '=', jobId)
        .select([
            'studyJob.id as jobId',
            'studyJob.round',
            'study.researcherId',
            'study.id as studyId',
            'org.id as orgId',
            'org.slug as orgSlug',
        ])
        .executeTakeFirstOrThrow(throwNotFound('job'))
}

type ScanJob = Awaited<ReturnType<typeof findScanJob>>

// Exactly these fields: storeS3File tags the object with every key it is given.
const jobInfo = (job: ScanJob): MinimalJobInfo => ({
    orgSlug: job.orgSlug,
    studyId: job.studyId,
    studyJobId: job.jobId,
})

async function storeScanLog(job: ScanJob, report: JobScanReport, source: string) {
    const logFileTypes = LOG_FILE_TYPES[report.status]
    if (!logFileTypes || !report.plaintextLog) return

    const encrypted = await encryptAndStoreLog({
        route: source,
        plaintextLog: report.plaintextLog,
        fileType: logFileTypes.encrypted,
        job,
    })
    // Both halves move together: replacing only the plaintext would show the reviewer
    // findings from a log the researcher cannot open.
    if (encrypted && !encrypted.stored) return

    const file = new File([report.plaintextLog], `${logFileTypes.plaintext.toLowerCase()}.txt`, {
        type: 'text/plain',
    })
    const plaintext = await storeStudyLogFile(jobInfo(job), file, logFileTypes.plaintext)
    if (!plaintext.stored) return
    // Written on every delivery, so a replaced log never keeps the version of the scan before it.
    await currentDb()
        .updateTable('studyJobFile')
        .set({ semgrepRulesetVersion: report.rulesetVersion ?? null })
        .where('id', '=', plaintext.id)
        .execute()
}

/**
 * Stores what a scan of a study job reported and moves the job on. Called by the semgrep-scan job, and
 * by the scanner webhook for a CodeBuild build that was still running when the runner took over.
 */
export async function recordJobScan(report: JobScanReport, source: string): Promise<void> {
    const job = await findScanJob(report.jobId)

    // A scan of code that has since been replaced would otherwise be stored and shown as this
    // round's verdict.
    const isStale = (stored: number) => {
        if (stored === report.round) return false
        logger.warn(
            `ignoring ${report.status} for job ${job.jobId}: round ${report.round} is no longer the round on the job`,
        )
        return true
    }
    if (isStale(job.round)) return

    // Stored before the lock: encryption and S3 uploads would otherwise hold every action on the study.
    await storeScanLog(job, report, source)
    if (report.semgrepJson) {
        const info = jobInfo(job)
        const body = new Blob([report.semgrepJson]).stream()
        await storeS3File(info, body, `${pathForJobScanArtifacts(info)}/semgrep.json`)
    }

    // CODE-SUBMITTED is owned by markCodeSubmitted; a stray scanner echo would corrupt the
    // append-only submission log.
    if (report.status === 'CODE-SUBMITTED') return

    // One transaction, so the job lock taken for the round check holds until the status is written.
    await withTransaction(currentDb(), async () => {
        if (isStale((await lockJobState(currentDb(), job.jobId)).round)) return
        try {
            await transitionJob(currentDb(), job.jobId, report.status, { actor: 'service', userId: job.researcherId })
        } catch (error) {
            // A second delivery of the same result is refused, and trying again would be refused too.
            if (!(error instanceof JobTransitionRefusedError)) throw error
        }
    })
}

export const semgrepScanPayloadSchema = z.object({ studyJobId: z.string(), round: z.number().int().positive() })
type SemgrepScanPayload = z.infer<typeof semgrepScanPayloadSchema>

// The runner's own line for a scan that could not finish, which the reviewer view reads as indeterminate.
const SCAN_DID_NOT_COMPLETE_LOG = 'Semgrep Scan: scan did not complete'

type ScanOutcome = Pick<JobScanReport, 'plaintextLog' | 'rulesetVersion' | 'semgrepJson'> & { failure?: unknown }

async function scanSubmission(job: ScanJob): Promise<ScanOutcome> {
    try {
        const config = semgrepRulesetConfig()
        if (!config.runnerFunctionName) throw new RulesetStoreNotConfigured('SEMGREP_RUNNER_FUNCTION_NAME is not set')
        const published = await readPublished(config.env)
        if (!published) throw new Error(`no Semgrep ruleset is published for ${config.env}`)

        const rulesetVersion = published.pointer.version
        const submission = { bucket: s3BucketName(), prefix: withS3Prefix(pathForStudyJobCode(jobInfo(job))) }
        const { log, semgrepJson, error } = await invokeScan({ rulesetVersion, submission }, config.runnerFunctionName)
        const failure = error ? new Error(`the Semgrep runner did not complete the scan: ${error}`) : undefined
        return { plaintextLog: log, rulesetVersion, semgrepJson, failure }
    } catch (failure) {
        return { plaintextLog: SCAN_DID_NOT_COMPLETE_LOG, failure }
    }
}

/**
 * Scans a submission round with the published ruleset in the JobWorker (OTTER-911). The scan is
 * advisory, so a scan that could not run is still recorded, as one that did not complete.
 */
export async function runSemgrepScan({ studyJobId, round }: SemgrepScanPayload): Promise<void> {
    let job: ScanJob
    try {
        job = await findScanJob(studyJobId)
    } catch (error) {
        if (!(error instanceof NotFoundError)) throw error
        // Deleted after the scan was queued (OTTER-1184). A throw would only have SQS deliver it again.
        logger.info(`skipping semgrep scan of round ${round}: study job ${studyJobId} no longer exists`)
        return
    }
    // A resubmit replaced this round's code and queued its own scan.
    if (job.round !== round) return

    const { failure, ...scan } = await scanSubmission(job)
    await recordJobScan({ jobId: studyJobId, status: 'CODE-SCANNED', round, ...scan }, 'semgrep-scan job')
    // Thrown after the result is stored, so the worker reports it and the round is not left pending.
    if (failure) throw failure
}
