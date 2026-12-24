import type { FileType } from '@/database/types'
import { logLabel } from '@/lib/file-type-helpers'
import logger from '@/lib/logger'
import { createEncryptedLogBlob } from '@/server/encryption/encrypt-log'
import { getReviewerPublicKeysForJob } from '@/server/db/queries'
import { storeStudyEncryptedLogFile } from '@/server/storage'

function logFilename(fileType: FileType): string {
    return logLabel(fileType).toLowerCase().replace(/\s+/g, '-') + '.txt'
}

interface EncryptAndStoreLogParams {
    route: string
    plaintextLog: string
    fileType: FileType
    job: { jobId: string; studyId: string; orgId: string; orgSlug: string }
}

// Null means no write was attempted, so there is no encrypted counterpart a plaintext twin could
// disagree with.
export async function encryptAndStoreLog({
    route,
    plaintextLog,
    fileType,
    job,
}: EncryptAndStoreLogParams): Promise<{ stored: boolean } | null> {
    try {
        const recipients = await getReviewerPublicKeysForJob(job.jobId)
        if (recipients.length === 0) return null

        const zipBlob = await createEncryptedLogBlob(plaintextLog, recipients, logFilename(fileType), job.jobId)
        const encryptedFile = new File([zipBlob], 'encrypted-logs.zip', { type: 'application/zip' })
        return await storeStudyEncryptedLogFile(
            { orgSlug: job.orgSlug, studyId: job.studyId, studyJobId: job.jobId },
            encryptedFile,
            fileType,
        )
    } catch (encryptionError) {
        logger.error('Failed to encrypt and store error log', encryptionError, {
            route,
            jobId: job.jobId,
            studyId: job.studyId,
            orgId: job.orgId,
        })
        return null
    }
}
