import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import {
    AccessDeniedException,
    GetMicrovmCommand,
    LambdaMicrovmsClient,
    ResourceNotFoundException,
    RunMicrovmCommand,
    type MicrovmState,
} from '@aws-sdk/client-lambda-microvms'
import {
    DeleteObjectCommand,
    GetObjectCommand,
    NoSuchKey,
    PutObjectCommand,
    S3ServiceException,
} from '@aws-sdk/client-s3'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { getS3Client } from '@/server/aws'
import { APP_BASE_URL, env } from '@/server/config'
import { fetchCodeEnvForStudyId } from '@/server/db/queries'
import { currentDb } from '@/server/request-context'
import { initializeWorkspaceCodeFiles } from '@/server/starter-code'
import { exceedsStudyTotal, studyFileStore } from '@/server/workspace-files'
import logger from '@/lib/logger'
import { MAX_STUDY_FILES_BYTES, MAX_STUDY_FILES_TEXT, MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILE_TEXT } from '@/lib/types'
import { getMicrovmConfig, type MicrovmConfig } from './config'

// The platform maximum. A MicroVM idle this long is suspended, and one suspended this long is
// terminated; its files are already in S3 by then.
const MAX_DURATION_SECONDS = 8 * 60 * 60
const MAX_IDLE_SECONDS = 15 * 60
// Long enough to cover a restore from snapshot, short of the Lambda's 30 s timeout.
export const READY_WAIT_MS = 15_000
const READY_POLL_MS = 200
// The browser opens the IDE url as soon as this returns, so the token only has to survive that redirect.
const LAUNCH_TOKEN_SECONDS = 60
// The MicroVM fetches every file right after it reads the list.
const FILE_URL_SECONDS = 300
// A reusable MicroVM still holds the study's files; any other state needs a fresh launch.
const LIVE_STATES: MicrovmState[] = ['PENDING', 'RUNNING', 'SUSPENDING', 'SUSPENDED']

type MicrovmRecord = { microvmId: string; syncTokenHash: string }
// Written before a MicroVM starts, so a second launch for the study sees one is on its way.
type LaunchClaim = { claimedAt: number }
type StoredRecord = { body: MicrovmRecord | LaunchClaim; etag: string }

// Longer than a launch takes: a claim older than this belongs to a request that died.
export const CLAIM_TTL_MS = 2 * 60_000

const isLaunched = (body: MicrovmRecord | LaunchClaim): body is MicrovmRecord => 'microvmId' in body
const recordKey = (studyId: string) => `studies/${studyId}/microvm.json`
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const managedConnector = (name: string) =>
    `arn:aws:lambda:${env.AWS_REGION || 'us-east-1'}:aws:network-connector:aws-network-connector:${name}`

let microvmsClient: LambdaMicrovmsClient | undefined
const microvms = () => (microvmsClient ??= new LambdaMicrovmsClient())

async function requireConfig(): Promise<MicrovmConfig> {
    const config = await getMicrovmConfig()
    if (!config) throw new Error('MicroVM IDE is not enabled in this environment')
    return config
}

async function readStored(bucket: string, studyId: string): Promise<StoredRecord | null> {
    try {
        const object = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: recordKey(studyId) }))
        return { body: JSON.parse(await object.Body!.transformToString()), etag: object.ETag! }
    } catch (e) {
        if (e instanceof NoSuchKey) return null
        throw e
    }
}

async function readJson<T>(bucket: string, key: string): Promise<T | null> {
    try {
        const object = await getS3Client().send(new GetObjectCommand({ Bucket: bucket, Key: key }))
        return JSON.parse(await object.Body!.transformToString())
    } catch (e) {
        if (e instanceof NoSuchKey) return null
        throw e
    }
}

/** The study's launched MicroVM, or null while there is none or one is still being claimed. */
async function readRecord(bucket: string, studyId: string): Promise<MicrovmRecord | null> {
    const stored = await readStored(bucket, studyId)
    return stored && isLaunched(stored.body) ? stored.body : null
}

const lostRace = (e: unknown) => e instanceof S3ServiceException && [409, 412].includes(e.$metadata.httpStatusCode ?? 0)

/**
 * Claims the right to launch the study's MicroVM, replacing `current` (null when there is no record).
 * A conditional write, so of two requests that both found no live MicroVM only one launches. Returns
 * the claim, with its etag, or null when another request claimed first.
 */
async function claimLaunch(
    bucket: string,
    studyId: string,
    current: StoredRecord | null,
): Promise<{ etag?: string } | null> {
    try {
        const put = await getS3Client().send(
            new PutObjectCommand({
                Bucket: bucket,
                Key: recordKey(studyId),
                Body: JSON.stringify({ claimedAt: Date.now() } satisfies LaunchClaim),
                ...(current ? { IfMatch: current.etag } : { IfNoneMatch: '*' }),
            }),
        )
        return { etag: put.ETag }
    } catch (e) {
        if (lostRace(e)) return null
        throw e
    }
}

async function microvmState(microvmId: string): Promise<{ state: MicrovmState; reason?: string } | null> {
    try {
        const vm = await microvms().send(new GetMicrovmCommand({ microvmIdentifier: microvmId }))
        return { state: vm.state!, reason: vm.stateReason }
    } catch (e) {
        if (e instanceof ResourceNotFoundException) return null
        // Access is granted per image, so a MicroVM from an image since deleted is unreadable. Its
        // study files are already in S3, and a launch replaces it.
        if (e instanceof AccessDeniedException) {
            logger.warn(`[microvm] ${microvmId} is not readable, treating it as gone:`, e)
            return null
        }
        throw e
    }
}

let secretsClient: SecretsManagerClient | undefined
const secretString = async (name: string) => {
    secretsClient ??= new SecretsManagerClient()
    const { SecretString } = await secretsClient.send(new GetSecretValueCommand({ SecretId: name }))
    return SecretString
}

async function claudeApiKey(config: MicrovmConfig): Promise<string | undefined> {
    return config.claudeApiKeySecret ? secretString(config.claudeApiKeySecret) : undefined
}

// Each sample-data secret holds one <PARTNER>_<DB>_DB_URL key, which the IDE reads from an environment
// variable of the same name. A database whose secret is missing is skipped rather than
// failing the launch, as a cluster may not be deployed in every environment.
async function sampleDataEnvironment(config: MicrovmConfig): Promise<Record<string, string>> {
    const entries = await Promise.all(
        config.sampleDataSecrets.map(async (name) => {
            try {
                return Object.entries(JSON.parse((await secretString(name)) ?? '{}') as Record<string, string>)
            } catch (e) {
                logger.warn(`[microvm] sample data secret ${name} unavailable:`, e)
                return []
            }
        }),
    )
    return Object.fromEntries(entries.flat())
}

async function codeEnvEnvironment(studyId: string): Promise<Record<string, string>> {
    const codeEnv = await fetchCodeEnvForStudyId(studyId, currentDb())
    return Object.fromEntries((codeEnv.settings?.environment ?? []).map(({ name, value }) => [name, value]))
}

/** Every variable a study's code gets: the code environment's own, and the sample-data credentials. */
export async function studyEnvironment(config: MicrovmConfig, studyId: string): Promise<Record<string, string>> {
    const [own, sampleData] = await Promise.all([codeEnvEnvironment(studyId), sampleDataEnvironment(config)])
    return { ...own, ...sampleData }
}

export type StudyPayloadFile = { path: string; mtime: number; size: number; url: string }

// Every stored file, dotfiles and empty ones included: a new MicroVM must get back what the last one
// synced. The MicroVM downloads each url itself and skips a 404, a file deleted since this listing.
export async function studyPayload(studyId: string): Promise<{ files: StudyPayloadFile[] }> {
    const store = await studyFileStore()
    const files = await Promise.all(
        (await store.list(studyId)).map(async (file) => ({
            path: file.name,
            mtime: Math.floor(file.mtime.getTime() / 1000),
            size: file.size,
            url: await store.presign(studyId, file.name, FILE_URL_SECONDS),
        })),
    )
    return { files }
}

// The environment and the secrets stay out of the run hook payload, which Lambda logs and keeps with
// the MicroVM: a code environment's variables can hold credentials too.
async function launchSecrets(config: MicrovmConfig, studyId: string) {
    const [apiKey, env] = await Promise.all([claudeApiKey(config), studyEnvironment(config, studyId)])
    return { claudeApiKey: apiKey, env }
}

async function launchMicrovm(config: MicrovmConfig, studyId: string): Promise<string> {
    const logCtx = `[microvm-launch study=${studyId}]`
    await initializeWorkspaceCodeFiles(studyId)
    const study = await studyPayload(studyId)

    const syncToken = randomBytes(32).toString('base64url')
    // It holds secrets and outlives its 300 s url: the workspaces bucket expires launch/ after a day
    // (iac management-app/microvm-stack.ts, lifecycleRules).
    const configKey = `launch/${randomUUID()}.json`
    const configUrl = await getSignedUrl(
        getS3Client(),
        new GetObjectCommand({ Bucket: config.workspacesBucket, Key: configKey }),
        { expiresIn: 300 },
    )
    // The study's files stay out of the run hook payload as well: a synced dotfile such as .Renviron
    // can hold credentials, and the payload is logged.
    const launchConfig = {
        study,
        ...(await launchSecrets(config, studyId)),
        sync: { url: `${APP_BASE_URL}/api/microvm/files`, token: syncToken, identity: { studyId } },
    }
    await getS3Client().send(
        new PutObjectCommand({ Bucket: config.workspacesBucket, Key: configKey, Body: JSON.stringify(launchConfig) }),
    )

    const run = await microvms().send(
        new RunMicrovmCommand({
            imageIdentifier: config.imageArn,
            executionRoleArn: config.executionRoleArn,
            ingressNetworkConnectors: [managedConnector('HTTP_INGRESS')],
            // Through the VPC, so the IDE reaches the sample-data databases.
            egressNetworkConnectors: [config.egressConnectorArn],
            idlePolicy: {
                maxIdleDurationSeconds: MAX_IDLE_SECONDS,
                suspendedDurationSeconds: MAX_DURATION_SECONDS,
                autoResumeEnabled: true,
            },
            logging: { cloudWatch: { logGroup: config.logGroup } },
            maximumDurationInSeconds: MAX_DURATION_SECONDS,
            runHookPayload: JSON.stringify({ c: configUrl }),
            clientToken: randomUUID(),
        }),
    )
    const record: MicrovmRecord = { microvmId: run.microvmId!, syncTokenHash: sha256(syncToken) }
    await getS3Client().send(
        new PutObjectCommand({
            Bucket: config.workspacesBucket,
            Key: recordKey(studyId),
            Body: JSON.stringify(record),
        }),
    )
    logger.info(`${logCtx} started ${record.microvmId}`)
    return record.microvmId
}

/**
 * Starts a MicroVM for the study unless one that still holds its files is running or suspended.
 * Returns a null id when another request is launching it; the launch status reports it as starting.
 */
export async function ensureMicrovm(studyId: string): Promise<{ microvmId: string | null }> {
    const config = await requireConfig()
    const stored = await readStored(config.workspacesBucket, studyId)
    if (stored && isLaunched(stored.body)) {
        const vm = await microvmState(stored.body.microvmId)
        if (vm && LIVE_STATES.includes(vm.state)) return { microvmId: stored.body.microvmId }
    }
    if (stored && !isLaunched(stored.body) && Date.now() - stored.body.claimedAt < CLAIM_TTL_MS) {
        return { microvmId: null }
    }

    const claim = await claimLaunch(config.workspacesBucket, studyId, stored)
    if (!claim) return { microvmId: null }
    try {
        return { microvmId: await launchMicrovm(config, studyId) }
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
            .catch((release) => logger.warn(`[microvm-launch study=${studyId}] could not release claim`, release))
        throw e
    }
}

export type WorkspaceLaunchStatus = {
    /** Set once the IDE is ready; the browser goes there. */
    url: string | null
    failed: boolean
    reason: string
}

const status = (fields: Partial<WorkspaceLaunchStatus> & Pick<WorkspaceLaunchStatus, 'reason'>) => ({
    url: null,
    failed: false,
    ...fields,
})

let launchKey: Promise<string> | undefined

// The name shows on the user's cursor in a shared editing session.
export type LaunchUser = { id: string; name: string }

/**
 * A token the IDE's CloudFront login function (iac management-app/microvm/login/index.mjs) exchanges
 * for access cookies to this one study. Callers must have checked the user's access to the study:
 * the token is the only proof the login function asks for.
 */
async function launchToken(config: MicrovmConfig, studyId: string, user: LaunchUser) {
    launchKey ??= secretString(config.launchTokenSecret).then(
        (key) => key!,
        (e) => {
            launchKey = undefined
            throw e
        },
    )
    const exp = Math.floor(Date.now() / 1000) + LAUNCH_TOKEN_SECONDS
    const claims = { study: studyId, user: user.id, name: user.name, exp }
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
    const signature = createHmac('sha256', await launchKey)
        .update(payload)
        .digest('base64url')
    return `${payload}.${signature}`
}

/**
 * Waits for the study's MicroVM to start, then returns the IDE url. The url carries a short-lived
 * launch token for the study, which the IDE's CloudFront login exchanges for access cookies.
 */
export async function getMicrovmLaunchStatus(
    studyId: string,
    user: LaunchUser,
    waitMs = READY_WAIT_MS,
): Promise<WorkspaceLaunchStatus> {
    const config = await requireConfig()
    const stored = await readStored(config.workspacesBucket, studyId)
    if (!stored) return status({ failed: true, reason: 'no MicroVM has been launched' })
    if (!isLaunched(stored.body)) return status({ reason: 'MicroVM is starting' })
    const record = stored.body

    const deadline = Date.now() + Math.min(waitMs, READY_WAIT_MS)
    for (;;) {
        const vm = await microvmState(record.microvmId)
        if (!vm || !LIVE_STATES.includes(vm.state)) {
            const reason = `MicroVM ${record.microvmId} is ${vm?.state ?? 'gone'}: ${vm?.reason ?? ''}`
            return status({ failed: true, reason })
        }
        // A suspended MicroVM resumes on its first request, so it is as good as running.
        if (vm.state !== 'PENDING') {
            const token = await launchToken(config, studyId, user)
            const url = `https://${config.ideDomain}/_auth/${studyId}/?t=${token}`
            return status({ reason: `MicroVM ${vm.state}`, url })
        }
        if (Date.now() > deadline) return status({ reason: 'MicroVM is starting' })
        await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
    }
}

// Study files are top-level, so anything naming a directory is not one.
const PLAIN_FILE_NAME = /^[^/\\]+$/

export type MicrovmFileSync = {
    studyId: string
    files: Array<{ path: string; content: string; mtime: number }>
    deleted: string[]
    /** Whether this request ends the push of a whole scan. si-hooks marks such a request with scannedAt. */
    endsScan: boolean
}

export type MicrovmFileSyncResult =
    | { applied: true }
    | { applied: false; reason: 'unauthorized' }
    | { applied: false; reason: 'too-large'; error: string }

const heartbeatKey = (studyId: string) => `studies/${studyId}/sync-heartbeat.json`
const pulledKey = (studyId: string) => `studies/${studyId}/sync-pulled.json`

/**
 * Unix ms, on the app's clock, before which the MicroVM took the newest scan it pushed in full, or
 * null before the first one.
 */
export async function readSyncHeartbeat(studyId: string): Promise<number | null> {
    const config = await requireConfig()
    return readHeartbeatAt(config.workspacesBucket, studyId)
}

const readHeartbeatAt = async (bucket: string, studyId: string) =>
    (await readJson<{ scannedAfter: number }>(bucket, heartbeatKey(studyId)))?.scannedAfter ?? null

/**
 * Records when the app served the MicroVM's file list. si-hooks runs one sync at a time: it lists the
 * files, then scans the study folder, then pushes. So the scan that the next full push carries was
 * taken after this time. That holds on the app's clock alone, whatever the MicroVM's clock says.
 */
export async function recordSyncPull(studyId: string, servedAt: number) {
    const config = await requireConfig()
    await getS3Client().send(
        new PutObjectCommand({
            Bucket: config.workspacesBucket,
            Key: pulledKey(studyId),
            Body: JSON.stringify({ servedAt }),
        }),
    )
}

// Callers hold the study row lock, so the heartbeat only moves forward.
async function recordSyncHeartbeat(bucket: string, studyId: string) {
    const pulledAt = (await readJson<{ servedAt: number }>(bucket, pulledKey(studyId)))?.servedAt ?? null
    if (pulledAt === null) return
    const heartbeatAt = await readHeartbeatAt(bucket, studyId)
    if (heartbeatAt !== null && heartbeatAt >= pulledAt) return
    await getS3Client().send(
        new PutObjectCommand({
            Bucket: bucket,
            Key: heartbeatKey(studyId),
            Body: JSON.stringify({ scannedAfter: pulledAt }),
        }),
    )
}

/**
 * Whether the study's MicroVM can hold edits it has not pushed yet. A suspended one pushed before it
 * suspended, and one in any other state is gone.
 */
export async function hasUnpushedMicrovmEdits(studyId: string): Promise<boolean> {
    const config = await getMicrovmConfig()
    if (!config) return false
    const record = await readRecord(config.workspacesBucket, studyId)
    if (!record) return false
    const vm = await microvmState(record.microvmId)
    return vm?.state === 'PENDING' || vm?.state === 'RUNNING'
}

/** Whether token is the one the study's IDE was launched with. Every call from an IDE proves its study this way. */
export async function verifySyncToken(studyId: string, token: string): Promise<boolean> {
    const config = await requireConfig()
    const record = await readRecord(config.workspacesBucket, studyId)
    if (!record) return false
    const expected = Buffer.from(record.syncTokenHash)
    const actual = Buffer.from(sha256(token))
    return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/**
 * Applies a MicroVM's file changes, all or none, and moves the heartbeat forward when the request
 * ends a scan. The caller must hold the study row lock (lockStudyRow), the one an upload and a
 * submission take.
 *
 * Pushes apply in the order they arrive, none is skipped. si-hooks sends one request at a time and
 * counts a change as synced only on a 2xx, so it sends a request it gave up on again in its next sync.
 */
export async function applyMicrovmFileSync(sync: MicrovmFileSync, token: string): Promise<MicrovmFileSyncResult> {
    // Checked again under the lock: a relaunch replaces the token.
    if (!(await verifySyncToken(sync.studyId, token))) return { applied: false, reason: 'unauthorized' }

    const files = sync.files
        .filter((file) => PLAIN_FILE_NAME.test(file.path))
        .map((file) => ({ ...file, data: Buffer.from(file.content, 'base64') }))
    const deleted = sync.deleted.filter((name) => PLAIN_FILE_NAME.test(name))

    const tooBig = files.find((file) => file.data.length > MAX_UPLOAD_FILE_BYTES)
    if (tooBig) return { applied: false, reason: 'too-large', error: `${tooBig.path}: ${MAX_UPLOAD_FILE_TEXT}` }
    const store = await studyFileStore()
    const writes = files.map((file) => ({ name: file.path, size: file.data.length }))
    if (exceedsStudyTotal(await store.list(sync.studyId), writes, deleted, MAX_STUDY_FILES_BYTES)) {
        return { applied: false, reason: 'too-large', error: MAX_STUDY_FILES_TEXT }
    }

    for (const file of files) {
        await store.write(sync.studyId, file.path, file.data, new Date(file.mtime * 1000))
    }
    for (const name of deleted) await store.remove(sync.studyId, name)
    if (sync.endsScan) await recordSyncHeartbeat((await requireConfig()).workspacesBucket, sync.studyId)
    return { applied: true }
}
