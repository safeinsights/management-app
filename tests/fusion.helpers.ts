import { createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, type KeyObject } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { vi } from 'vitest'
import { db } from '@/database'
import { openStudyJob } from '@/database/job-status-writer'
import type { FusionLegRunStatus } from '@/database/types'
import type { Org } from '@/schema/org'
import { insertFusionParticipants } from '@/server/db/fusion'
import { FUSION_API_AUDIENCE } from '@/server/fusion/auth'
import { signKeyBlob, tunnelKeyFingerprint } from '@/server/fusion/key-blob'
import type { PublishKeyRequest, StatusReport } from '@/server/fusion/schemas'
import { faker } from '@faker-js/faker'
import { readTestSupportFile } from './unit/files'
import { insertTestOrg } from './unit/orgs'
import { insertTestStudyOnly } from './unit/studies'

export const TEST_RELAY_URL = 'wss://relay.test/ws'

let signingKeys: { privatePem: string; publicPem: string } | undefined

const fusionSigningKeys = () => {
    if (!signingKeys) {
        const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
        signingKeys = {
            privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
            publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        }
    }
    return signingKeys
}

// Undone by vi.unstubAllEnvs(). Returns the key a relay would verify tokens with.
export const stubFusionConfig = () => {
    const { privatePem, publicPem } = fusionSigningKeys()
    vi.stubEnv('FUSION_SIGNING_PRIVATE_KEY_PEM', privatePem)
    vi.stubEnv('FUSION_RELAY_WS_URL', TEST_RELAY_URL)
    return publicPem
}

export type FusionSide = {
    org: Org
    privateKey: KeyObject
    jobId: string
    role: 'source' | 'destination'
}

const insertSideOrg = async (keyName: string) => ({
    org: await insertTestOrg({
        slug: faker.string.alpha(10).toLowerCase(),
        type: 'enclave',
        publicKey: await readTestSupportFile(`${keyName}public_key.pem`),
    }),
    privateKey: createPrivateKey(await readTestSupportFile(`${keyName}private_key.pem`)),
})

export const insertTestLegRun = (
    leg: { legId: string; source: FusionSide; destination: FusionSide },
    { attempt = 1, status = 'READY' as FusionLegRunStatus, launchDeadlineAt = null as Date | null } = {},
) =>
    db
        .insertInto('fusionLegRun')
        .values({
            legId: leg.legId,
            attempt,
            status,
            launchDeadlineAt,
            sourceJobId: leg.source.jobId,
            destinationJobId: leg.destination.jobId,
            relaySessionId: `rs-${randomUUID()}`,
            sessionNonce: randomBytes(32).toString('base64url'),
        })
        .returningAll()
        .executeTakeFirstOrThrow()

// An approved study with one source, a job per side and a run. The two organizations have different keys.
export const insertTestFusionStudy = async (run: Parameters<typeof insertTestLegRun>[1] = {}) => {
    const lab = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type: 'lab' })
    const destinationOrg = await insertSideOrg('')
    const sourceOrg = await insertSideOrg('enclave_')
    const { study } = await insertTestStudyOnly({ org: destinationOrg.org, submittedByOrg: lab })
    await db.updateTable('study').set({ isFusion: true }).where('id', '=', study.id).execute()
    await insertFusionParticipants(db, {
        studyId: study.id,
        destinationOrgId: destinationOrg.org.id,
        sourceOrgIds: [sourceOrg.org.id],
    })
    const { id: legId } = await db
        .selectFrom('fusionLeg')
        .select('id')
        .where('studyId', '=', study.id)
        .executeTakeFirstOrThrow()

    const destinationJob = await openStudyJob(db, study.id, { actor: 'qa' })
    const sourceJob = await openStudyJob(db, study.id, { actor: 'qa', sourceOrgId: sourceOrg.org.id })
    const destination: FusionSide = { ...destinationOrg, jobId: destinationJob.id, role: 'destination' }
    const source: FusionSide = { ...sourceOrg, jobId: sourceJob.id, role: 'source' }
    const legRun = await insertTestLegRun({ legId, source, destination }, run)
    return { studyId: study.id, legId, source, destination, legRun }
}

export type FusionFixture = Awaited<ReturnType<typeof insertTestFusionStudy>>

export const signFusionOrgJwt = (
    { org, privateKey }: Pick<FusionSide, 'org' | 'privateKey'>,
    claims: Record<string, unknown> = {},
) => {
    const now = Math.floor(Date.now() / 1000)
    const payload = { iss: org.slug, aud: FUSION_API_AUDIENCE, iat: now, exp: now + 60, ...claims }
    const present = Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined))
    // noTimestamp also drops an iat that was given, so it is only for a token meant to have none.
    return jwt.sign(present, privateKey, { algorithm: 'RS256', noTimestamp: payload.iat === undefined })
}

type RequestOptions = { query?: Record<string, string>; body?: unknown; token?: string | null }

export const fusionRequest = (
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    side: FusionSide,
    { query = {}, body, token = signFusionOrgJwt(side) }: RequestOptions = {},
) => {
    const search = new URLSearchParams(query).toString()
    return new Request(`http://app.test${path}${search && `?${search}`}`, {
        method,
        headers: token === null ? {} : { authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    })
}

// What a Setup App sends for a tunnel that has just generated its keys.
export const keyBlobFor = (
    { studyId, legId }: Pick<FusionFixture, 'studyId' | 'legId'>,
    side: FusionSide,
    connectionId: string = randomUUID(),
): PublishKeyRequest => {
    const keys = { publicKey: randomBytes(32), popKey: randomBytes(32) }
    const ids = { studyId, jobId: side.jobId, legId, connectionId }
    return {
        ...ids,
        publicKey: keys.publicKey.toString('base64url'),
        popKey: keys.popKey.toString('base64url'),
        fingerprint: tunnelKeyFingerprint(keys),
        keySignature: signKeyBlob(side.privateKey, { ...ids, ...keys }).toString('base64url'),
    }
}

export const statusReportFor = (
    { studyId, legId }: Pick<FusionFixture, 'studyId' | 'legId'>,
    side: FusionSide,
    connectionId: string,
    overrides: Partial<StatusReport> = {},
): StatusReport => ({
    studyId,
    jobId: side.jobId,
    legId,
    orgSlug: side.org.slug,
    role: side.role,
    connectionId,
    state: 'CHANNEL_UP',
    relayAdmitted: true,
    ownGeneration: 1,
    framesSent: 0,
    messagesSent: 0,
    messagesAcked: 0,
    messagesReceived: 0,
    roundsCompleted: 0,
    outboxDepth: 0,
    pendingAcks: 0,
    peerKeyRejected: false,
    reason: 'interval',
    reportedAt: new Date().toISOString(),
    ...overrides,
})

export const consumedCaps = (rounds: number): StatusReport['caps'] => ({
    consumed: { rounds, responsePlaintextBytes: rounds * 100, queryPlaintextBytes: rounds * 10 },
    budget: { roundsUsed: rounds, responseBytesUsed: rounds * 100, queryBytesUsed: rounds * 10 },
})
