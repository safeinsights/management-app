import { randomUUID } from 'node:crypto'
import {
    AccessDeniedException,
    CreateMicrovmAuthTokenCommand,
    GetMicrovmCommand,
    LambdaMicrovmsClient,
    ResourceNotFoundException,
    RunMicrovmCommand,
    TerminateMicrovmCommand,
    type MicrovmState,
} from '@aws-sdk/client-lambda-microvms'
import {
    DeleteObjectCommand,
    GetObjectCommand,
    NoSuchKey,
    PutObjectCommand,
    S3ServiceException,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { DBExecutor } from '@/database'
import type { CommandLines } from '@/database/types-manual'
import { ActionFailure } from '@/lib/errors'
import logger from '@/lib/logger'
import { getS3Client } from '@/server/aws'
import { env } from '@/server/config'
import { fetchCodeEnvForStudyId } from '@/server/db/queries'
import { getMicrovmConfig, type MicrovmConfig } from './config'
import { requireRunnerImage } from './images'
import { currentIdeMicrovmId, studyEnvironment, terminateUnrecorded } from './workspaces'

// The runner is the study's code environment image with the run agent; see iac's microvm/runner.
// The IDE's terminal is a session on it, and the two keep the study folder equal.

// The agent's port for the IDE. Its lifecycle hooks are on another port, which no token opens.
const RUNNER_PORT = 8080
const TOKEN_MINUTES = 60
// Longer than the IDE's own 15 minutes, so a runner is not suspended under an IDE still in use.
const MAX_IDLE_SECONDS = 20 * 60
const MAX_DURATION_SECONDS = 8 * 60 * 60
const START_WAIT_MS = 15_000
const START_POLL_MS = 250
// A runner in one of these states still has the study's session and files.
const REUSABLE: MicrovmState[] = ['PENDING', 'RUNNING', 'SUSPENDING', 'SUSPENDED']

export type RunnerAnswer =
    | { ready: true; id: string; endpoint: string; token: string; expiresAt: number; commandLines: CommandLines }
    | { ready: false; message: string }

// ideMicrovmId is the IDE VM the runner syncs with. A record from before it was kept has none.
type RunnerRecord = { microvmId: string; imageVersion: string; ideMicrovmId?: string }
// Written before a runner starts, so a second request for the study sees one is on its way.
type RunnerClaim = { claimedAt: number }
type StoredRecord = { body: RunnerRecord | RunnerClaim; etag: string }

// Longer than a runner takes to start: a claim older than this belongs to a request that died.
const CLAIM_TTL_MS = 2 * 60_000

const recordKey = (studyId: string) => `studies/${studyId}/runner.json`
const managedConnector = (name: string) =>
    `arn:aws:lambda:${env.AWS_REGION || 'us-east-1'}:aws:network-connector:aws-network-connector:${name}`
const isRunner = (body: RunnerRecord | RunnerClaim): body is RunnerRecord => 'microvmId' in body

let client: LambdaMicrovmsClient | undefined
const microvms = () => (client ??= new LambdaMicrovmsClient())

async function readRecord(bucket: string, studyId: string): Promise<StoredRecord | null> {
    try {
        const object = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: recordKey(studyId) }))
        return { body: JSON.parse(await object.Body!.transformToString()), etag: object.ETag! }
    } catch (e) {
        if (e instanceof NoSuchKey) return null
        throw e
    }
}

const lostRace = (e: unknown) => e instanceof S3ServiceException && [409, 412].includes(e.$metadata.httpStatusCode ?? 0)

/**
 * Claims the right to start the study's runner, replacing `current` (null when there is no record).
 * A conditional write, so of two requests that both found no usable runner only one starts a VM.
 * Returns the claim, with its etag, or null when another request claimed first.
 */
async function claimRunner(
    bucket: string,
    studyId: string,
    current: StoredRecord | null,
): Promise<{ etag?: string } | null> {
    try {
        const put = await getS3Client().send(
            new PutObjectCommand({
                Bucket: bucket,
                Key: recordKey(studyId),
                Body: JSON.stringify({ claimedAt: Date.now() } satisfies RunnerClaim),
                ...(current ? { IfMatch: current.etag } : { IfNoneMatch: '*' }),
            }),
        )
        return { etag: put.ETag }
    } catch (e) {
        if (lostRace(e)) return null
        throw e
    }
}

async function runnerVm(microvmId: string): Promise<{ state: MicrovmState; endpoint?: string } | null> {
    try {
        const vm = await microvms().send(new GetMicrovmCommand({ microvmIdentifier: microvmId }))
        return { state: vm.state!, endpoint: vm.endpoint }
    } catch (e) {
        // Access is granted per image, so a runner whose image was deleted is unreadable.
        if (e instanceof ResourceNotFoundException || e instanceof AccessDeniedException) return null
        throw e
    }
}

async function startRunner(
    config: MicrovmConfig,
    studyId: string,
    image: { imageArn: string; imageVersion: string },
    ideMicrovmId: string,
): Promise<RunnerRecord> {
    // The variables hold the sample-data credentials, and the service logs the run hook payload, so
    // the agent reads them from a short-lived address instead. The bucket's launch/ lifecycle rule removes
    // the object after about 2 days: a day to expire and, as the bucket keeps versions, a day more for
    // the noncurrent version (iac management-app/microvm-stack.ts).
    const configKey = `launch/${randomUUID()}.json`
    await getS3Client().send(
        new PutObjectCommand({
            Bucket: config.workspacesBucket,
            Key: configKey,
            Body: JSON.stringify({ env: await studyEnvironment(config, studyId) }),
        }),
    )
    const configUrl = await getSignedUrl(
        getS3Client(),
        new GetObjectCommand({ Bucket: config.workspacesBucket, Key: configKey }),
        { expiresIn: 300 },
    )
    const run = await microvms().send(
        new RunMicrovmCommand({
            imageIdentifier: image.imageArn,
            imageVersion: image.imageVersion,
            executionRoleArn: config.executionRoleArn,
            ingressNetworkConnectors: [managedConnector('HTTP_INGRESS')],
            // Through the VPC, so code reaches the sample-data databases as it does in the IDE.
            egressNetworkConnectors: [config.egressConnectorArn],
            idlePolicy: {
                maxIdleDurationSeconds: MAX_IDLE_SECONDS,
                suspendedDurationSeconds: MAX_DURATION_SECONDS,
                autoResumeEnabled: true,
            },
            logging: { cloudWatch: { logGroup: config.runnerLogGroup } },
            maximumDurationInSeconds: MAX_DURATION_SECONDS,
            runHookPayload: JSON.stringify({ c: configUrl }),
            clientToken: randomUUID(),
        }),
    )
    const record: RunnerRecord = { microvmId: run.microvmId!, imageVersion: image.imageVersion, ideMicrovmId }
    try {
        await getS3Client().send(
            new PutObjectCommand({
                Bucket: config.workspacesBucket,
                Key: recordKey(studyId),
                Body: JSON.stringify(record),
            }),
        )
    } catch (e) {
        // Off the record, nothing would find this runner again, and the retry starts another one.
        await terminateUnrecorded(`[microvm-runner study=${studyId}]`, record.microvmId)
        throw e
    }
    logger.info(`[microvm-runner study=${studyId}] started ${record.microvmId} on image version ${record.imageVersion}`)
    return record
}

async function waitUntilStarted(microvmId: string) {
    const deadline = Date.now() + START_WAIT_MS
    for (;;) {
        const vm = await runnerVm(microvmId)
        if (!vm || vm.state !== 'PENDING' || Date.now() > deadline) return vm
        await new Promise((resolve) => setTimeout(resolve, START_POLL_MS))
    }
}

/**
 * The study's runner, started if it has none, with a token that reaches it and nothing else.
 * The caller has already proved which study it is (verifySyncToken): nothing here is named by it.
 */
export async function ensureRunner(studyId: string, db: DBExecutor): Promise<RunnerAnswer> {
    const config = await getMicrovmConfig()
    if (!config) return { ready: false, message: 'The run environment is not available here.' }

    let image
    try {
        image = await requireRunnerImage(studyId, db)
    } catch (e) {
        if (e instanceof ActionFailure) return { ready: false, message: e.message }
        throw e
    }

    const starting: RunnerAnswer = { ready: false, message: 'The run environment is starting.' }
    // Only an IDE calls this, so its VM is on record unless that record is being replaced.
    const ideMicrovmId = await currentIdeMicrovmId(studyId)
    if (!ideMicrovmId) return starting

    let record: RunnerRecord
    let vm: Awaited<ReturnType<typeof runnerVm>>
    const stored = await readRecord(config.workspacesBucket, studyId)
    if (stored && !isRunner(stored.body) && Date.now() - stored.body.claimedAt < CLAIM_TTL_MS) return starting

    // A runner that is in use keeps the image version it started with. A researcher's terminals are
    // sessions on that VM; a new image version reaches the study when this runner has ended.
    // A runner serves one IDE VM only. A new IDE VM has no sync record, so with the old runner it
    // would pull back the files deleted in the app since that runner last synced.
    const previous = stored && isRunner(stored.body) ? stored.body : null
    vm = previous ? await runnerVm(previous.microvmId) : null
    if (previous && vm && REUSABLE.includes(vm.state) && previous.ideMicrovmId === ideMicrovmId) {
        record = previous
    } else {
        const claim = await claimRunner(config.workspacesBucket, studyId, stored)
        if (claim && previous && vm && REUSABLE.includes(vm.state)) {
            await microvms()
                .send(new TerminateMicrovmCommand({ microvmIdentifier: previous.microvmId }))
                .catch((e) =>
                    logger.warn(`[runner study=${studyId}] could not terminate old runner ${previous.microvmId}`, e),
                )
        }
        if (!claim) {
            // Another request claimed it first; its runner is the study's.
            const winner = await readRecord(config.workspacesBucket, studyId)
            if (!winner || !isRunner(winner.body)) return starting
            record = winner.body
            vm = await waitUntilStarted(record.microvmId)
        } else {
            try {
                record = await startRunner(config, studyId, image, ideMicrovmId)
            } catch (e) {
                // Released so the next request retries now instead of reporting "starting" until the claim expires.
                await getS3Client()
                    .send(
                        new DeleteObjectCommand({
                            Bucket: config.workspacesBucket,
                            Key: recordKey(studyId),
                            IfMatch: claim.etag,
                        }),
                    )
                    .catch((release) => logger.warn(`[runner study=${studyId}] could not release claim`, release))
                throw e
            }
            vm = await waitUntilStarted(record.microvmId)
        }
    }
    if (!vm?.endpoint || vm.state === 'PENDING') return starting

    const auth = await microvms().send(
        new CreateMicrovmAuthTokenCommand({
            microvmIdentifier: record.microvmId,
            expirationInMinutes: TOKEN_MINUTES,
            allowedPorts: [{ port: RUNNER_PORT }],
        }),
    )
    const { commandLines } = await fetchCodeEnvForStudyId(studyId, db)
    return {
        ready: true,
        // The IDE's sync keeps a record for one runner; a new id tells it the record is void. With
        // no record the sync deletes nothing, which is safe only because a new IDE VM gets a new runner.
        id: record.microvmId,
        endpoint: vm.endpoint.startsWith('https://') ? vm.endpoint : `https://${vm.endpoint}`,
        token: auth.authToken!['X-aws-proxy-auth'],
        expiresAt: Date.now() + TOKEN_MINUTES * 60_000,
        commandLines,
    }
}
