import { createPrivateKey } from 'node:crypto'
import { describe, expect, it, readTestSupportFile } from '@/tests/unit.helpers'
import { keyBlobSignaturePayload, signKeyBlob, verifyKeyBlobSignature } from './key-blob'

const INPUT = {
    studyId: 'study-fixture-1',
    jobId: 'job-fixture-é',
    legId: '0193e1c0-7b1a-7000-8000-00000000000a',
    connectionId: '6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b',
    publicKey: Buffer.alloc(32, 0x11),
    popKey: Buffer.alloc(32, 0x22),
}

// Printed by fusion-tunnel-app's keyBlobSignaturePayload (src/schemas/bma.ts, commit f5138d4) for INPUT.
// If this changes, the tunnel rejects every key this app relays: change both sides together.
const TUNNEL_PAYLOAD_HEX =
    '53492d465553494f4e2d54554e4e454c2d4b45592d7631' +
    '000f73747564792d666978747572652d31' +
    '000e6a6f622d666978747572652dc3a9' +
    '002430313933653163302d376231612d373030302d383030302d303030303030303030303061' +
    '002436663164326333622d346135392d346536662d386137622d396330643165326633613462' +
    '11'.repeat(32) +
    '22'.repeat(32)

const orgKeys = async () => ({
    privateKey: createPrivateKey(await readTestSupportFile('private_key.pem')),
    publicKeyPem: await readTestSupportFile('public_key.pem'),
})

describe('key blob signature', () => {
    it('builds the same payload bytes as the tunnel', () => {
        expect(keyBlobSignaturePayload(INPUT).toString('hex')).toBe(TUNNEL_PAYLOAD_HEX)
    })

    it('verifies a blob signed with the organization key', async () => {
        const { privateKey, publicKeyPem } = await orgKeys()

        expect(verifyKeyBlobSignature(publicKeyPem, INPUT, signKeyBlob(privateKey, INPUT))).toBe(true)
    })

    it('rejects a signature made for another leg, job or key', async () => {
        const { privateKey, publicKeyPem } = await orgKeys()
        const signature = signKeyBlob(privateKey, INPUT)

        expect(verifyKeyBlobSignature(publicKeyPem, { ...INPUT, legId: 'another-leg' }, signature)).toBe(false)
        expect(verifyKeyBlobSignature(publicKeyPem, { ...INPUT, jobId: 'another-job' }, signature)).toBe(false)
        expect(verifyKeyBlobSignature(publicKeyPem, { ...INPUT, popKey: Buffer.alloc(32, 0x33) }, signature)).toBe(
            false,
        )
    })

    it('rejects a signature by another organization', async () => {
        const { privateKey } = await orgKeys()
        const otherPublicKeyPem = await readTestSupportFile('enclave_public_key.pem')

        expect(verifyKeyBlobSignature(otherPublicKeyPem, INPUT, signKeyBlob(privateKey, INPUT))).toBe(false)
    })

    it('answers false, not an error, for an unreadable organization key', async () => {
        const { privateKey } = await orgKeys()

        expect(verifyKeyBlobSignature('not a pem', INPUT, signKeyBlob(privateKey, INPUT))).toBe(false)
    })

    // Field boundaries are length-prefixed, so moving a character between fields changes the bytes.
    it('does not let two different inputs share a payload', () => {
        const shifted = { ...INPUT, studyId: 'study-fixture-', jobId: `1${INPUT.jobId}` }

        expect(keyBlobSignaturePayload(shifted).equals(keyBlobSignaturePayload(INPUT))).toBe(false)
    })
})
