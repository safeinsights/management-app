import { createHash, createPublicKey, sign as rsaSign, verify as rsaVerify, type KeyObject } from 'node:crypto'

// Byte-for-byte the tunnel's signature payload (fusion-tunnel-app src/schemas/bma.ts). The tunnel
// verifies a peer's blob against the pinned org key, so a difference here rejects every key.
export const TUNNEL_KEY_DOMAIN = 'SI-FUSION-TUNNEL-KEY-v1'

export type KeyBlobSignatureInput = {
    studyId: string
    jobId: string
    legId: string
    connectionId: string
    publicKey: Buffer
    popKey: Buffer
}

const lengthPrefixed = (value: string): Buffer => {
    const bytes = Buffer.from(value, 'utf8')
    if (bytes.byteLength > 0xffff) throw new RangeError('signature field exceeds 65535 bytes')
    const length = Buffer.alloc(2)
    length.writeUInt16BE(bytes.byteLength, 0)
    return Buffer.concat([length, bytes])
}

// legId is part of the payload so a hub's blob for one leg cannot be replayed into another.
export const keyBlobSignaturePayload = (input: KeyBlobSignatureInput): Buffer =>
    Buffer.concat([
        Buffer.from(TUNNEL_KEY_DOMAIN, 'ascii'),
        lengthPrefixed(input.studyId),
        lengthPrefixed(input.jobId),
        lengthPrefixed(input.legId),
        lengthPrefixed(input.connectionId),
        input.publicKey,
        input.popKey,
    ])

// Not covered by the signature, so it is recomputed before a relay token vouches for it.
export const tunnelKeyFingerprint = ({ publicKey, popKey }: Pick<KeyBlobSignatureInput, 'publicKey' | 'popKey'>) =>
    createHash('sha256').update(publicKey).update(popKey).digest('base64url')

// The Setup App signs with the org key; this app only does so in tests.
export const signKeyBlob = (orgPrivateKey: KeyObject, input: KeyBlobSignatureInput): Buffer =>
    rsaSign('sha256', keyBlobSignaturePayload(input), orgPrivateKey)

// False for anything that does not verify, an unreadable key included: the caller answers one way.
export const verifyKeyBlobSignature = (
    orgPublicKeyPem: string,
    input: KeyBlobSignatureInput,
    signature: Buffer,
): boolean => {
    try {
        return rsaVerify('sha256', keyBlobSignaturePayload(input), createPublicKey(orgPublicKeyPem), signature)
    } catch {
        return false
    }
}
