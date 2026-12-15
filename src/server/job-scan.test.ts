import { InvokeCommand } from '@aws-sdk/client-lambda'
import { SendMessageCommand } from '@aws-sdk/client-sqs'
import type { RulesetPointer } from '@/lib/semgrep-rulesets/schemas'
import { onSemgrepScanRequested } from '@/server/events'
import { retriesOnFailure, runJob } from '@/server/jobs/registry'
import { stubJobQueue } from '@/tests/job-queue.helpers'
import { stubRulesBucket, stubRunner } from '@/tests/semgrep-rules-s3.helpers'
import { db, describe, expect, insertTestOrg, insertTestStudyJobData, it, vi } from '@/tests/unit.helpers'

const APP_BUCKET = 'mgmt-app-unit'
const DID_NOT_COMPLETE = 'Semgrep Scan: scan did not complete'
const CLEAN_SCAN = {
    mode: 'scan',
    rulesetVersion: 'v3',
    outcome: 'NO-FINDINGS',
    log: 'Semgrep Scan: no findings\nR and Python files analyzed: 1\n  main.R',
    semgrepJson: '{"results":[]}',
}

// The S3 mock replaces every S3 client, so this one bucket also receives what the app stores.
function stubBuckets(published: string | null) {
    const bucket = stubRulesBucket({ env: 'dev' })
    vi.stubEnv('BUCKET_NAME', APP_BUCKET)
    vi.stubEnv('S3_KEY_PREFIX', '')
    if (!published) return bucket
    const pointer: RulesetPointer = {
        schemaVersion: 1,
        version: published,
        publishedAt: new Date().toISOString(),
        publishedBy: { userId: null, name: 'Ada Admin' },
        kind: 'publish',
        previousVersion: null,
        requestId: crypto.randomUUID(),
    }
    bucket.put('rulesets/dev/published.json', JSON.stringify(pointer))
    return bucket
}

const stubScan = (reply: object) => stubRunner(() => ({ payload: JSON.stringify(reply) }))

async function insertSubmittedJob() {
    // The Data Partner org has no reviewer, so there is no key to encrypt the log for.
    const org = await insertTestOrg({ type: 'enclave', slug: 'scan-dp' })
    const submittedByOrg = await insertTestOrg({ type: 'lab', slug: 'scan-lab' })
    const { job, study } = await insertTestStudyJobData({ org, submittedByOrg, jobStatus: 'CODE-SUBMITTED' })
    return { job, codePrefix: `studies/${org.slug}/${study.id}/jobs/${job.id}/code` }
}

const scanJob = (studyJobId: string, round = 1) => runJob({ job: 'semgrep-scan', payload: { studyJobId, round } })

const scanLogOf = (studyJobId: string) =>
    db
        .selectFrom('studyJobFile')
        .select(['path', 'semgrepRulesetVersion'])
        .where('studyJobId', '=', studyJobId)
        .where('fileType', '=', 'SECURITY-SCAN-LOG')
        .executeTakeFirst()

const statusOf = async (studyJobId: string) =>
    (await db.selectFrom('studyJob').select('currentStatus').where('id', '=', studyJobId).executeTakeFirstOrThrow())
        .currentStatus

describe('semgrep-scan job', () => {
    it('scans the submitted code with the published ruleset and records the result', async () => {
        const bucket = stubBuckets('v3')
        const lambda = stubScan(CLEAN_SCAN)
        const { job, codePrefix } = await insertSubmittedJob()

        await scanJob(job.id)

        expect(JSON.parse(String(lambda.commandCalls(InvokeCommand)[0].args[0].input.Payload))).toEqual({
            mode: 'scan',
            rulesetVersion: 'v3',
            submission: { bucket: APP_BUCKET, prefix: codePrefix },
        })
        const log = await scanLogOf(job.id)
        expect(log?.semgrepRulesetVersion).toBe('v3')
        expect(bucket.read(log!.path)).toBe(CLEAN_SCAN.log)
        expect(bucket.read(`scan-artifacts/jobs/${job.id}/semgrep.json`)).toBe(CLEAN_SCAN.semgrepJson)
        expect(await statusOf(job.id)).toBe('CODE-SCANNED')
    })

    // The scan is advisory: the round gets a result either way, and the worker reports the failure.
    it.each([
        { cause: 'no ruleset is published', published: null, reply: CLEAN_SCAN, thrown: 'no Semgrep ruleset' },
        {
            cause: 'the runner reports an error',
            published: 'v3',
            reply: { ...CLEAN_SCAN, outcome: 'DID-NOT-COMPLETE', log: DID_NOT_COMPLETE, error: 'submission-empty' },
            thrown: 'submission-empty',
        },
        {
            cause: 'the runner answers with something else',
            published: 'v3',
            reply: { mode: 'gate' },
            thrown: 'runner-response-invalid',
        },
    ])('records a scan that did not complete when $cause', async ({ published, reply, thrown }) => {
        const bucket = stubBuckets(published)
        stubScan(reply)
        const { job } = await insertSubmittedJob()

        await expect(scanJob(job.id)).rejects.toThrow(thrown)

        const log = await scanLogOf(job.id)
        expect(bucket.read(log!.path)).toBe(DID_NOT_COMPLETE)
        expect(await statusOf(job.id)).toBe('CODE-SCANNED')
    })

    it('is delivered again after a failure, and the second scan replaces the first result', async () => {
        const bucket = stubBuckets('v3')
        const replies = [{ mode: 'gate' }, CLEAN_SCAN]
        stubRunner(() => ({ payload: JSON.stringify(replies.shift()) }))
        const { job } = await insertSubmittedJob()

        await expect(scanJob(job.id)).rejects.toThrow('runner-response-invalid')
        expect(retriesOnFailure({ job: 'semgrep-scan', payload: { studyJobId: job.id, round: 1 } })).toBe(true)
        await scanJob(job.id)

        const log = await scanLogOf(job.id)
        expect(log?.semgrepRulesetVersion).toBe('v3')
        expect(bucket.read(log!.path)).toBe(CLEAN_SCAN.log)
        expect(await statusOf(job.id)).toBe('CODE-SCANNED')
    })

    it('leaves a round alone once a resubmit has replaced it', async () => {
        stubBuckets('v3')
        const lambda = stubScan(CLEAN_SCAN)
        const { job } = await insertSubmittedJob()

        await scanJob(job.id, 2)

        expect(lambda.commandCalls(InvokeCommand)).toHaveLength(0)
        expect(await scanLogOf(job.id)).toBeUndefined()
        expect(await statusOf(job.id)).toBe('CODE-SUBMITTED')
    })

    // OTTER-1184: a throw answers the worker with a 500, and SQS delivers the scan again and again.
    it('finishes without scanning when the study job has been deleted', async () => {
        stubBuckets('v3')
        const lambda = stubScan(CLEAN_SCAN)

        await expect(scanJob(crypto.randomUUID())).resolves.toBeUndefined()

        expect(lambda.commandCalls(InvokeCommand)).toHaveLength(0)
    })
})

describe('onSemgrepScanRequested', () => {
    it('queues the scan for the worker', async () => {
        const queue = stubJobQueue()

        await onSemgrepScanRequested({ studyJobId: 'job-1', round: 2 })

        const [sent] = queue.commandCalls(SendMessageCommand)
        expect(JSON.parse(sent.args[0].input.MessageBody!)).toEqual({
            job: 'semgrep-scan',
            payload: { studyJobId: 'job-1', round: 2 },
        })
    })
})
