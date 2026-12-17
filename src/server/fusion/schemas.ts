import { z } from 'zod'

// The Management App side of the fusion contract, copied from fusion-tunnel-app at bc20fca:
// src/schemas/{bma,provisioning,channel}.ts, src/lib/lifecycle.ts, and the relay token claims in
// src/relay-protocol.ts. That repo owns it. Change it there first, then copy.

const base64urlBytes = (bytes: number) =>
    z.base64url().refine((value) => Buffer.from(value, 'base64url').byteLength === bytes, {
        message: `must decode to ${bytes} bytes`,
    })
const Id = z.string().min(1).max(128)
const OrgSlug = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)

const TUNNEL_STATES = [
    'AWAITING_CONFIG',
    'CONFIGURED',
    'PEER_KEY_VERIFIED',
    'RELAY_ATTACHED',
    'CHANNEL_UP',
    'CLOSING',
    'CLOSED',
    'ERRORED',
    'LIMIT_EXCEEDED',
] as const

export const RoleSchema = z.enum(['source', 'destination'])
export const TerminalCodeSchema = z.enum(['STUDY_COMPLETE', 'SESSION_ERRORED', 'LIMIT_EXCEEDED'])
export type TerminalCode = z.infer<typeof TerminalCodeSchema>

export const CapsConsumedSchema = z.object({
    rounds: z.int().nonnegative(),
    responsePlaintextBytes: z.int().nonnegative(),
    queryPlaintextBytes: z.int().nonnegative(),
})

const BudgetSchema = z.object({
    roundsUsed: z.int().nonnegative(),
    roundsMax: z.int().positive().optional(),
    responseBytesUsed: z.int().nonnegative(),
    responseBytesMax: z.int().positive().optional(),
    queryBytesUsed: z.int().nonnegative(),
    queryBytesMax: z.int().positive().optional(),
    roundsPerHourUsed: z.int().nonnegative().optional(),
    roundsPerHourMax: z.int().positive().optional(),
})

const KeyBlobSchema = z.object({
    connectionId: z.uuid(),
    publicKey: base64urlBytes(32),
    popKey: base64urlBytes(32),
    fingerprint: base64urlBytes(32),
    keySignature: z.base64url().min(1),
})

export const PublishKeyRequestSchema = KeyBlobSchema.extend({ studyId: Id, jobId: Id, legId: Id })
export type PublishKeyRequest = z.infer<typeof PublishKeyRequestSchema>
export const PublishKeyResponseSchema = z.object({ generation: z.int().positive() })

export const PeerKeyResponseSchema = KeyBlobSchema.extend({
    studyId: Id,
    jobId: Id,
    legId: Id,
    orgSlug: OrgSlug,
    generation: z.int().positive(),
})
export type PeerKeyResponse = z.infer<typeof PeerKeyResponseSchema>

export const RelaySessionResponseSchema = z.object({
    relayEndpoint: z.url({ protocol: /^(wss|ws|https|http)$/ }),
    relaySessionId: Id,
    relayToken: z.string().min(1),
    relayTokenExpiresAt: z.iso.datetime(),
    role: RoleSchema,
    direction: z.string().min(1).max(128),
    peerOrgSlug: OrgSlug,
    sessionNonce: base64urlBytes(32),
})
export type RelaySessionResponse = z.infer<typeof RelaySessionResponseSchema>

// Strict, so a report can carry counters and identifiers but never payload content.
export const StatusReportSchema = z.strictObject({
    studyId: Id,
    jobId: Id,
    legId: Id,
    orgSlug: OrgSlug,
    role: RoleSchema,
    connectionId: z.uuid(),
    state: z.enum(TUNNEL_STATES),
    relayAdmitted: z.boolean(),
    epochTag: z
        .string()
        .regex(/^[0-9a-f]{16}$/)
        .optional(),
    ownGeneration: z.int().positive(),
    peerGeneration: z.int().positive().optional(),
    framesSent: z.int().nonnegative(),
    messagesSent: z.int().nonnegative(),
    messagesAcked: z.int().nonnegative(),
    messagesReceived: z.int().nonnegative(),
    roundsCompleted: z.int().nonnegative(),
    outboxDepth: z.int().nonnegative(),
    pendingAcks: z.int().nonnegative(),
    caps: z.strictObject({ consumed: CapsConsumedSchema, budget: BudgetSchema }).optional(),
    peerKeyRejected: z.boolean(),
    terminal: z.strictObject({ code: TerminalCodeSchema, reason: z.string().max(256) }).optional(),
    reason: z.enum(['interval', 'near_limit', 'transition', 'terminal', 'shutdown']),
    reportedAt: z.iso.datetime(),
})
export type StatusReport = z.infer<typeof StatusReportSchema>

export const RELAY_TOKEN_AUDIENCE = 'safeinsights:fusion-relay'
export const RELAY_TOKEN_ISSUER = 'safeinsights:bma'

export const RelayTokenClaimsSchema = z.object({
    aud: z.literal(RELAY_TOKEN_AUDIENCE),
    iss: z.literal(RELAY_TOKEN_ISSUER),
    exp: z.int(),
    iat: z.int(),
    relaySessionId: Id,
    role: RoleSchema,
    fingerprint: base64urlBytes(32),
    popKey: base64urlBytes(32),
    studyId: Id,
    jobId: Id,
    legId: Id,
})
export type RelayTokenClaims = z.infer<typeof RelayTokenClaimsSchema>

// Query strings. Unknown parameters are ignored: the Setup App also names its peer, which this app
// reads from the leg instead.
export const LegQuerySchema = z.object({ studyId: Id, legId: Id })
export const RelaySessionQuerySchema = LegQuerySchema.extend({ jobId: Id, role: RoleSchema })
