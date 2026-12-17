import {
    createTestQueryWrapper,
    describe,
    expect,
    faker,
    it,
    readTestSupportFile,
    renderHook,
    waitFor,
} from '@/tests/unit.helpers'
import { enclaveKeyPair } from '@/tests/artifact.helpers'
import { ResultsWriter } from 'si-encryption/job-results/writer'
import { flipByte, openArchive, packArchive, tamper, writeLegacyCbcArchive } from 'si-encryption/testing/archive'
import { fingerprintKeyData, pemToArrayBuffer } from 'si-encryption/util'
import type { JobFileInfo } from '@/lib/types'
import { ArchiveIntegrityError, useDecryptFiles, type EncryptedJobFile } from './use-decrypt-files'

const FILENAME = 'results.csv'
const CONTENTS = 'participant_count,mean_score\n4128,72.4\n'
const JOB_ID = '0193a1f0-0000-7000-8000-000000000001'
const OTHER_JOB_ID = '0193a1f0-0000-7000-8000-000000000002'

const toArrayBuffer = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer

const recipient = async () => {
    const publicKey = pemToArrayBuffer(await readTestSupportFile('public_key.pem'))
    return { publicKey, fingerprint: await fingerprintKeyData(publicKey) }
}

const asJobFile = async (archive: Blob): Promise<EncryptedJobFile> => ({
    studyJobFileId: faker.string.uuid(),
    fileType: 'ENCRYPTED-RESULT',
    name: 'results.zip',
    encryptedBody: await archive.arrayBuffer(),
    recipientKeys: {},
})

const decrypt = async (file: EncryptedJobFile, jobId = JOB_ID) => {
    let decrypted: JobFileInfo[] | undefined
    let failure: Error | undefined

    const { result } = renderHook(
        () =>
            useDecryptFiles({
                encryptedFiles: [file],
                jobId,
                onSuccess: (files) => {
                    decrypted = files
                },
                onError: (err) => {
                    failure = err
                },
            }),
        { wrapper: createTestQueryWrapper() },
    )

    result.current.decrypt(await readTestSupportFile('private_key.pem'))
    await waitFor(() => expect(decrypted ?? failure).toBeDefined())
    if (failure) throw failure

    return decrypted as JobFileInfo[]
}

const currentArchive = async (options: { jobId?: string } = { jobId: JOB_ID }) => {
    const writer = new ResultsWriter([await recipient()], options)
    await writer.addFile(FILENAME, toArrayBuffer(CONTENTS))
    return writer.generate()
}

const archiveForAnotherKey = async () => {
    const { publicKey, fingerprint } = await enclaveKeyPair()
    const writer = new ResultsWriter([{ publicKey, fingerprint }], { jobId: JOB_ID })
    await writer.addFile(FILENAME, toArrayBuffer(CONTENTS))
    return { archive: await writer.generate(), fingerprint }
}

const expectDecryptsToContents = (files: JobFileInfo[]) => {
    expect(files).toHaveLength(1)
    expect(files[0].path).toBe(FILENAME)
    expect(new TextDecoder().decode(new Uint8Array(files[0].contents))).toBe(CONTENTS)
}

describe('useDecryptFiles', () => {
    it('refuses a legacy AES-CBC archive as tampering', async () => {
        const archive = await writeLegacyCbcArchive([await recipient()], { [FILENAME]: toArrayBuffer(CONTENTS) })

        // Pins the fixture: a manifest that gained a cipher would be refused for another reason.
        const { manifest } = await openArchive(archive)
        expect(manifest.cipher).toBeUndefined()
        expect(manifest.version).toBeUndefined()

        await expect(decrypt(await asJobFile(archive))).rejects.toThrow(ArchiveIntegrityError)
    })

    it('refuses a current archive whose manifest is downgraded to claim AES-CBC', async () => {
        const { manifest, bodies } = await openArchive(await currentArchive())
        const downgraded = await packArchive({ ...manifest, cipher: 'AES-CBC' }, bodies)

        await expect(decrypt(await asJobFile(downgraded))).rejects.toThrow(ArchiveIntegrityError)
    })

    it('reads a current archive', async () => {
        expectDecryptsToContents(await decrypt(await asJobFile(await currentArchive())))
    })

    // A researcher is not in the manifest; the server hands over wraps made for their key at
    // share time, mirroring what fetchEncryptedJobFilesAction returns.
    it('reads a current archive as a researcher with wraps served alongside it', async () => {
        const me = await recipient()
        const { publicKey, fingerprint } = await enclaveKeyPair()
        const writer = new ResultsWriter([{ publicKey, fingerprint }, me], { jobId: JOB_ID })
        await writer.addFile(FILENAME, toArrayBuffer(CONTENTS))

        const zip = await writer.generate()
        const { manifest } = await openArchive(zip)
        const myWrap = manifest.files[FILENAME].keys[me.fingerprint].crypt
        const archive = await tamper(zip, {
            manifest: (m) => {
                delete m.files[FILENAME].keys[me.fingerprint]
            },
        })
        const file = await asJobFile(archive)
        file.recipientKeys = { [FILENAME]: myWrap }

        expectDecryptsToContents(await decrypt(file))
    })

    it('reports a dropped file as tampering rather than a bad key', async () => {
        const archive = await tamper(await currentArchive(), { drop: [FILENAME] })

        await expect(decrypt(await asJobFile(archive))).rejects.toThrow(ArchiveIntegrityError)
    })

    it('reports a tampered file body as tampering rather than a bad key', async () => {
        const { manifest, bodies } = await openArchive(await currentArchive())
        const corrupted = await packArchive(manifest, [{ ...bodies[0], blob: await flipByte(bodies[0].blob) }])

        await expect(decrypt(await asJobFile(corrupted))).rejects.toThrow(ArchiveIntegrityError)
    })

    // OTTER-1185: tells a job id mismatch apart from a bad key wrap or a damaged body, with no key material.
    it('describes the archive that failed decryption', async () => {
        const { manifest, bodies } = await openArchive(await currentArchive())
        const corrupted = await packArchive(manifest, [{ ...bodies[0], blob: await flipByte(bodies[0].blob) }])
        const file = await asJobFile(corrupted)

        const failure = await decrypt(file).catch((err: unknown) => err)

        expect(failure).toBeInstanceOf(ArchiveIntegrityError)
        expect((failure as ArchiveIntegrityError).diagnostics).toEqual({
            jobId: JOB_ID,
            manifestJobId: JOB_ID,
            cipher: 'AES-GCM',
            fileType: 'ENCRYPTED-RESULT',
            studyJobFileId: file.studyJobFileId,
            byteLength: file.encryptedBody.byteLength,
            manifestEntryCount: 1,
            failedEntryIndex: 0,
            keyUnwraps: true,
        })
    })

    it('describes a tampered wrapped key apart from a damaged body', async () => {
        const { fingerprint } = await recipient()
        const other = await archiveForAnotherKey()
        const { manifest: otherManifest } = await openArchive(other.archive)
        const archive = await tamper(await currentArchive(), {
            manifest: (m) => {
                m.files[FILENAME].keys[fingerprint].crypt = otherManifest.files[FILENAME].keys[other.fingerprint].crypt
            },
        })

        const failure = await decrypt(await asJobFile(archive)).catch((err: unknown) => err)

        expect((failure as ArchiveIntegrityError).diagnostics).toMatchObject({ failedEntryIndex: 0, keyUnwraps: false })
    })

    it('names no failed entry when the archive fails before any entry is read', async () => {
        const archive = await currentArchive({ jobId: OTHER_JOB_ID })

        const failure = await decrypt(await asJobFile(archive)).catch((err: unknown) => err)

        expect((failure as ArchiveIntegrityError).diagnostics).toMatchObject({
            manifestJobId: OTHER_JOB_ID,
            failedEntryIndex: null,
            keyUnwraps: null,
        })
    })

    // The key is a listed recipient, so a wrap of it that fails to unwrap was altered in the archive.
    // Must not read as a wrong key: that would hide the signal and send the user off to replace a
    // key that is fine.
    it("reports a recipient's tampered wrapped key as tampering rather than a bad key", async () => {
        const { fingerprint } = await recipient()
        const other = await archiveForAnotherKey()
        const { manifest: otherManifest } = await openArchive(other.archive)

        const archive = await tamper(await currentArchive(), {
            manifest: (m) => {
                m.files[FILENAME].keys[fingerprint].crypt = otherManifest.files[FILENAME].keys[other.fingerprint].crypt
            },
        })

        await expect(decrypt(await asJobFile(archive))).rejects.toThrow(ArchiveIntegrityError)
    })

    describe('a key the archive was not encrypted for', () => {
        it('is rejected as a wrong key, not tampering, when absent from the manifest', async () => {
            const { archive } = await archiveForAnotherKey()

            const failure = await decrypt(await asJobFile(archive)).catch((err: Error) => err)
            expect(failure).toBeInstanceOf(Error)
            expect(failure).not.toBeInstanceOf(ArchiveIntegrityError)
        })

        // A researcher's wrapped keys are spliced in under whatever key they enter, so only the unwrap catches it.
        it('is rejected as a wrong key, not tampering, when its wrapped key does not unwrap', async () => {
            const { archive, fingerprint } = await archiveForAnotherKey()
            const { manifest } = await openArchive(archive)
            const file = await asJobFile(archive)
            file.recipientKeys = { [FILENAME]: manifest.files[FILENAME].keys[fingerprint].crypt }

            const failure = await decrypt(file).catch((err: Error) => err)
            expect(failure).toBeInstanceOf(Error)
            expect(failure).not.toBeInstanceOf(ArchiveIntegrityError)
        })

        // Wraps were served for the artifact but none names this file: the server's rows and the
        // manifest disagree, which no key of the user's can fix.
        it('is not blamed on the key when the wraps served do not cover the file', async () => {
            const { archive, fingerprint } = await archiveForAnotherKey()
            const { manifest } = await openArchive(archive)
            const file = await asJobFile(archive)
            file.recipientKeys = { 'some-other-file.csv': manifest.files[FILENAME].keys[fingerprint].crypt }

            await expect(decrypt(file)).rejects.toThrow(ArchiveIntegrityError)
        })
    })

    it('refuses an archive belonging to a different job', async () => {
        const archive = await currentArchive({ jobId: OTHER_JOB_ID })

        await expect(decrypt(await asJobFile(archive))).rejects.toThrow(ArchiveIntegrityError)
    })

    // The TOA must start writing a job id in the same release: once it emits GCM, an unbound
    // archive is refused outright rather than read as belonging to whichever job asked (OTTER-782).
    it('refuses a current archive bound to no job at all', async () => {
        const archive = await currentArchive({})

        await expect(decrypt(await asJobFile(archive))).rejects.toThrow(ArchiveIntegrityError)
    })
})
