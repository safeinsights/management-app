import { expect, test, vi } from 'vitest'
import * as apiHandler from './route'
import {
    insertTestJob,
    insertTestJobInfo,
    insertTestJobStatus,
    insertTestJobStatuses,
    testUploadFile,
} from '@/tests/unit.helpers'
import type { StudyJobStatus } from '@/database/types'
import { s3Available } from '@/tests/s3.helpers'
import { db } from '@/database'
import { pathForStudyJob } from '@/lib/paths'
import { sendDataPartnerCodeErroredEmail, sendDataPartnerOutputsNeedReviewEmail } from '@/server/mailer'
import { storeS3File } from '@/server/aws'
import { fetchFileContents } from '@/server/storage'
import { flushDeferred } from '@/tests/vitest.setup'

vi.mock('@/server/mailer', () => ({
    sendDataPartnerOutputsNeedReviewEmail: vi.fn(),
    sendDataPartnerCodeErroredEmail: vi.fn(),
}))

vi.mock('@/server/aws', () => ({
    storeS3File: vi.fn(),
    fetchS3File: vi.fn(async function* () {
        yield new Uint8Array([116, 101, 115, 116]) // 'test'
    }),
    signedUrlForFile: vi.fn(),
}))

// Stored artifacts take now(), which a test transaction holds at its start, so a history that must
// predate the delivery is dated an hour back, its INITIATED row included.
const insertJobWithPastStatuses = async (statuses: StudyJobStatus[]) => {
    const { jobInfo } = await insertTestJobInfo()
    const start = Date.now() - 60 * 60 * 1000
    const job = await insertTestJob(jobInfo.studyId, { at: new Date(start) })
    for (const [index, status] of statuses.entries()) {
        await insertTestJobStatus(job.id, status, { at: new Date(start + (index + 1) * 1000) })
    }
    return { ...jobInfo, studyJobId: job.id }
}

// Real S3 round-trip, so skipped without SeaweedFS locally; on CI s3.helpers throws instead.
test.skipIf(!s3Available)('uploading results', async () => {
    const { jobInfo } = await insertTestJobInfo()
    const studyJobId = jobInfo.studyJobId

    const file = testUploadFile('testfile.txt', 'text/plain')

    const formData = new FormData()
    formData.append('result', file)

    const req = new Request('http://localhost', {
        method: 'PUT',
        body: formData,
    })

    const resp = await apiHandler.POST(req, { params: Promise.resolve({ jobId: studyJobId }) })
    expect(resp.ok).toBe(true)
    await flushDeferred()
    expect(sendDataPartnerOutputsNeedReviewEmail).toHaveBeenCalled()

    const sr = await db
        .selectFrom('studyJobFile')
        .select(['path', 'fileType'])
        .where('studyJobFile.studyJobId', '=', studyJobId)
        .executeTakeFirstOrThrow()

    expect(sr).toMatchObject({
        path: expect.any(String),
        fileType: 'ENCRYPTED-RESULT',
    })

    const contents = await fetchFileContents(sr.path)
    expect(contents).toBeInstanceOf(Blob)
})

// Storage writes each field as an object tag and fails on one that is not a string.
test('hands storage only the identifying fields of the job', async () => {
    const { jobInfo } = await insertTestJobInfo()
    const formData = new FormData()
    formData.append('result', testUploadFile('r.txt', 'text/plain'))
    const resp = await apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
        params: Promise.resolve({ jobId: jobInfo.studyJobId }),
    })

    expect(resp.ok).toBe(true)
    const { studyJobId, studyId, orgSlug } = jobInfo
    expect(vi.mocked(storeS3File).mock.lastCall?.[0]).toEqual({ studyJobId, studyId, orgSlug })
})

// RUN-COMPLETE is committed before the email, and a retry reads as already announced, so a failed email
// must not fail the upload.
test.skipIf(!s3Available)('answers a results upload even when the outputs email fails', async () => {
    const { jobInfo } = await insertTestJobInfo()
    vi.mocked(sendDataPartnerOutputsNeedReviewEmail).mockRejectedValueOnce(new Error('database unavailable'))

    const formData = new FormData()
    formData.append('result', testUploadFile('r.txt', 'text/plain'))
    const resp = await apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
        params: Promise.resolve({ jobId: jobInfo.studyJobId }),
    })
    await flushDeferred()

    expect(resp.ok).toBe(true)
    expect(sendDataPartnerOutputsNeedReviewEmail).toHaveBeenCalled()
})

// Once a job is RUN-COMPLETE its encrypted results are frozen under already-shared keys, so a
// re-post must be rejected rather than overwrite them. Re-runs use a NEW job.
test.skipIf(!s3Available)('rejects a second results upload once the job is already complete', async () => {
    const { jobInfo } = await insertTestJobInfo()
    const jobId = jobInfo.studyJobId

    const post = () => {
        const formData = new FormData()
        formData.append('result', testUploadFile('r.txt', 'text/plain'))
        return apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
            params: Promise.resolve({ jobId }),
        })
    }

    expect((await post()).ok).toBe(true)

    const second = await post()
    expect(second.status).toBe(422)

    const rows = await db
        .selectFrom('studyJobFile')
        .select('id')
        .where('studyJobId', '=', jobId)
        .where('fileType', '=', 'ENCRYPTED-RESULT')
        .execute()
    expect(rows).toHaveLength(1)
})

// OTTER-642: an errored run never reaches RUN-COMPLETE, so a retried error delivery used to sail
// past the completion guard and re-send the reviewer email.
test.skipIf(!s3Available)('absorbs a repeated log-only (errored) delivery without announcing it twice', async () => {
    const { jobInfo } = await insertTestJobInfo()
    const jobId = jobInfo.studyJobId

    const post = () => {
        const formData = new FormData()
        formData.append('log', testUploadFile('log.txt', 'text/plain'))
        return apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
            params: Promise.resolve({ jobId }),
        })
    }

    expect((await post()).ok).toBe(true)
    expect((await post()).ok).toBe(true)
    await flushDeferred()

    const logRows = await db
        .selectFrom('studyJobFile')
        .select('id')
        .where('studyJobId', '=', jobId)
        .where('fileType', '=', 'ENCRYPTED-CODE-RUN-LOG')
        .execute()
    expect(logRows).toHaveLength(1)

    const erroredStatuses = await db
        .selectFrom('jobStatusChange')
        .select('id')
        .where('studyJobId', '=', jobId)
        .where('status', '=', 'JOB-ERRORED')
        .execute()
    expect(erroredStatuses).toHaveLength(1)

    expect(sendDataPartnerCodeErroredEmail).toHaveBeenCalledTimes(1)
    expect(sendDataPartnerOutputsNeedReviewEmail).not.toHaveBeenCalled()
})

// The scan and packaging steps also record JOB-ERRORED, and one of those must not block a real
// delivery. The earlier error already emailed the Data Partner, so no outputs review is requested.
test.skipIf(!s3Available)('a prior scan/packaging JOB-ERRORED does not block a results delivery', async () => {
    const { jobInfo } = await insertTestJobInfo()
    const jobId = jobInfo.studyJobId

    await insertTestJobStatus(jobId, 'JOB-ERRORED')

    const formData = new FormData()
    formData.append('result', testUploadFile('r.txt', 'text/plain'))
    const resp = await apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
        params: Promise.resolve({ jobId }),
    })
    expect(resp.status).toBe(200)

    const runComplete = await db
        .selectFrom('jobStatusChange')
        .select('id')
        .where('studyJobId', '=', jobId)
        .where('status', '=', 'RUN-COMPLETE')
        .execute()
    expect(runComplete).toHaveLength(1)
    await flushDeferred()
    expect(sendDataPartnerOutputsNeedReviewEmail).not.toHaveBeenCalled()
})

// A delivery can store its run log and still fail before the status insert and the reviewer email.
// The TOA's retry carries results new to the job, so it is not a repeat and completes normally.
test.skipIf(!s3Available)('completes a retried delivery whose log was already stored', async () => {
    const { jobInfo } = await insertTestJobInfo()
    const jobId = jobInfo.studyJobId

    const jobPath = pathForStudyJob(jobInfo)
    await db
        .insertInto('studyJobFile')
        .values({
            studyJobId: jobId,
            path: `${jobPath}/results/encrypted-code-run-log.zip`,
            name: 'encrypted-code-run-log.zip',
            fileType: 'ENCRYPTED-CODE-RUN-LOG',
        })
        .execute()

    const formData = new FormData()
    formData.append('log', testUploadFile('log.txt', 'text/plain'))
    formData.append('result', testUploadFile('r.txt', 'text/plain'))
    const resp = await apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
        params: Promise.resolve({ jobId }),
    })
    expect(resp.status).toBe(200)

    const files = await db.selectFrom('studyJobFile').select('fileType').where('studyJobId', '=', jobId).execute()
    expect(files.filter((f) => f.fileType === 'ENCRYPTED-CODE-RUN-LOG')).toHaveLength(1)
    expect(files.filter((f) => f.fileType === 'ENCRYPTED-RESULT')).toHaveLength(1)

    const runComplete = await db
        .selectFrom('jobStatusChange')
        .select('id')
        .where('studyJobId', '=', jobId)
        .where('status', '=', 'RUN-COMPLETE')
        .execute()
    expect(runComplete).toHaveLength(1)
})

// Artifact presence alone would read the retry as a repeat and leave the job running forever, so a
// delivery only counts as handled once the outcome status is recorded.
test.skipIf(!s3Available)('records a missing outcome when the retry carries nothing new', async () => {
    const { jobInfo } = await insertTestJobInfo()
    const jobId = jobInfo.studyJobId

    const jobPath = pathForStudyJob(jobInfo)
    await db
        .insertInto('studyJobFile')
        .values({
            studyJobId: jobId,
            path: `${jobPath}/results/encrypted-code-run-log.zip`,
            name: 'encrypted-code-run-log.zip',
            fileType: 'ENCRYPTED-CODE-RUN-LOG',
        })
        .execute()

    const formData = new FormData()
    formData.append('log', testUploadFile('log.txt', 'text/plain'))
    const resp = await apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
        params: Promise.resolve({ jobId }),
    })
    expect(resp.status).toBe(200)
    await flushDeferred()

    const errored = await db
        .selectFrom('jobStatusChange')
        .select('id')
        .where('studyJobId', '=', jobId)
        .where('status', '=', 'JOB-ERRORED')
        .execute()
    expect(errored).toHaveLength(1)
    expect(sendDataPartnerCodeErroredEmail).toHaveBeenCalledTimes(1)
})

// JOB-ERRORED is shared with the scanner and the containerizer, so a bare status lookup would read
// one of theirs as proof this callback already finished.
test.skipIf(!s3Available)("records a run failure that a prior stage's JOB-ERRORED would have masked", async () => {
    const jobInfo = await insertJobWithPastStatuses(['CODE-SUBMITTED', 'JOB-ERRORED', 'CODE-APPROVED', 'JOB-READY'])
    const jobId = jobInfo.studyJobId

    const jobPath = pathForStudyJob(jobInfo)
    await db
        .insertInto('studyJobFile')
        .values({
            studyJobId: jobId,
            path: `${jobPath}/results/encrypted-code-run-log.zip`,
            name: 'encrypted-code-run-log.zip',
            fileType: 'ENCRYPTED-CODE-RUN-LOG',
        })
        .execute()

    const formData = new FormData()
    formData.append('log', testUploadFile('log.txt', 'text/plain'))
    const resp = await apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
        params: Promise.resolve({ jobId }),
    })
    expect(resp.status).toBe(200)

    const errored = await db
        .selectFrom('jobStatusChange')
        .select('id')
        .where('studyJobId', '=', jobId)
        .where('status', '=', 'JOB-ERRORED')
        .execute()
    expect(errored).toHaveLength(2)
    await flushDeferred()
    expect(sendDataPartnerCodeErroredEmail).toHaveBeenCalledTimes(1)
})

// setup-app sends PUT JOB-ERRORED and then this log, and the PUT has already emailed the Data Partner.
test.skipIf(!s3Available)("does not email again for a log that follows the runner's own JOB-ERRORED", async () => {
    const jobInfo = await insertJobWithPastStatuses(['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', 'JOB-ERRORED'])
    const jobId = jobInfo.studyJobId

    const formData = new FormData()
    formData.append('log', testUploadFile('log.txt', 'text/plain'))
    const resp = await apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
        params: Promise.resolve({ jobId }),
    })
    expect(resp.ok).toBe(true)
    await flushDeferred()

    expect(sendDataPartnerCodeErroredEmail).not.toHaveBeenCalled()
})

// The row lock is deliberately not unit-tested: pg-transactional-tests runs every test on one
// connection inside one transaction, so two requests cannot contend.

// A late delivery can carry an artifact the job never had. It is kept, since nothing was released
// for that slot, but appending RUN-COMPLETE after FILES-APPROVED would break the round-closing
// invariant and email the reviewer about a decided study.
test.skipIf(!s3Available)('does not record an outcome once the round has been decided', async () => {
    const { jobInfo } = await insertTestJobInfo()
    const jobId = jobInfo.studyJobId

    await insertTestJobStatuses(jobId, ['JOB-ERRORED', 'FILES-APPROVED'])

    const formData = new FormData()
    formData.append('log', testUploadFile('log.txt', 'text/plain'))
    formData.append('result', testUploadFile('r.txt', 'text/plain'))
    const resp = await apiHandler.POST(new Request('http://localhost', { method: 'POST', body: formData }), {
        params: Promise.resolve({ jobId }),
    })
    expect(resp.status).toBe(200)

    const files = await db.selectFrom('studyJobFile').select('fileType').where('studyJobId', '=', jobId).execute()
    expect(files.filter((f) => f.fileType === 'ENCRYPTED-RESULT')).toHaveLength(1)

    const runComplete = await db
        .selectFrom('jobStatusChange')
        .select('id')
        .where('studyJobId', '=', jobId)
        .where('status', '=', 'RUN-COMPLETE')
        .execute()
    expect(runComplete).toHaveLength(0)
    await flushDeferred()
    expect(sendDataPartnerOutputsNeedReviewEmail).not.toHaveBeenCalled()
})

test.skipIf(!s3Available)('uploading logs', async () => {
    const { jobInfo } = await insertTestJobInfo()
    const studyJobId = jobInfo.studyJobId
    const logContents = 'long line one\nlog line two\n'
    const encoder = new TextEncoder()
    const file = new File([encoder.encode(logContents)], 'testfile.log', { type: 'text/plain' })

    const formData = new FormData()
    formData.append('log', file)

    const req = new Request('http://localhost', {
        method: 'PUT',
        body: formData,
    })

    const resp = await apiHandler.POST(req, { params: Promise.resolve({ jobId: studyJobId }) })
    expect(resp.ok).toBe(true)
    await flushDeferred()
    expect(sendDataPartnerCodeErroredEmail).toHaveBeenCalled()

    const sr = await db
        .selectFrom('studyJobFile')
        .select(['path', 'fileType'])
        .where('studyJobFile.studyJobId', '=', studyJobId)
        .executeTakeFirstOrThrow()

    expect(sr).toMatchObject({
        path: expect.any(String),
        fileType: 'ENCRYPTED-CODE-RUN-LOG',
    })

    const contents = await fetchFileContents(sr.path)
    expect(contents).toBeInstanceOf(Blob)
})
