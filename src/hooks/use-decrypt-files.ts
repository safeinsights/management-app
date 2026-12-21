import { reportMutationError } from '@/components/errors'
import { ENCRYPTED_TO_APPROVED } from '@/lib/file-type-helpers'
import type { JobFileInfo } from '@/lib/types'
import { isNotEmpty } from '@mantine/form'
import { useForm, useMutation } from '@/common'
import { ResultsReader, ResultsIntegrityError, type DecryptedEntry } from 'si-encryption/job-results/reader'
import { CURRENT_CIPHER, unwrapAesKey } from 'si-encryption/job-results/crypto'
import { fingerprintPublicKeyFromPrivateKey, pemToArrayBuffer, privateKeyFromBuffer } from 'si-encryption/util'
import type { FileType } from '@/database/types'
import * as Sentry from '@sentry/nextjs'

// `recipientKeys` is set only for lab researchers, who are not manifest recipients, and is empty
// for enclave reviewers, who decrypt with their own key.
export type EncryptedJobFile = {
    studyJobFileId: string
    fileType: FileType
    name: string
    encryptedBody: ArrayBuffer
    recipientKeys: Record<string, string>
}

class KeyParseError extends Error {}
class DecryptionError extends Error {}
class WrongKeyError extends Error {}

// Enough to tell a job id mismatch from a bad key wrap or a damaged body (OTTER-1185). No key material.
// `failedEntryIndex` and `keyUnwraps` are null when the failure came before any entry was read.
type ArchiveDiagnostics = {
    jobId: string
    manifestJobId: string | null
    cipher: string | null
    fileType: FileType
    studyJobFileId: string
    byteLength: number
    manifestEntryCount: number
    failedEntryIndex: number | null
    keyUnwraps: boolean | null
}

export class ArchiveIntegrityError extends Error {
    constructor(
        message: string,
        options?: ErrorOptions,
        readonly diagnostics?: ArchiveDiagnostics,
    ) {
        super(message, options)
    }
}

export const ARCHIVE_INTEGRITY_MESSAGE =
    'These results failed verification and may have been altered. Contact your administrator.'

async function readArchive(
    artifact: EncryptedJobFile,
    privateKey: ArrayBuffer,
    fingerprint: string,
    jobId: string,
): Promise<DecryptedEntry[]> {
    const reader = new ResultsReader(
        new Blob([artifact.encryptedBody]),
        privateKey,
        fingerprint,
        artifact.recipientKeys,
        // Legacy AES-CBC archives authenticate nothing, so a hostile store could forge one; they are
        // refused outright.
        { jobId, requireAuthenticatedCipher: true },
    )
    // Captured so approval can re-wrap each key per researcher.
    const entries: DecryptedEntry[] = []
    let readingEntries = false
    try {
        await proveKey(reader, privateKey, fingerprint, artifact.recipientKeys)
        readingEntries = true
        for await (const { path, contents, rawAesKey } of reader.entries()) {
            entries.push({ path, contents, rawAesKey })
        }
        return entries
    } catch (err) {
        if (err instanceof WrongKeyError) throw err

        // Once a GCM manifest is read, proveKey has settled that the key is a recipient, so a decrypt
        // rejection is tampering, not a wrong key. Before that, the error may still be something else.
        const authenticated = reader.manifest.cipher === CURRENT_CIPHER

        if (err instanceof ResultsIntegrityError || authenticated) {
            const diagnostics: ArchiveDiagnostics = {
                jobId,
                manifestJobId: reader.manifest.jobId ?? null,
                cipher: reader.manifest.cipher ?? null,
                fileType: artifact.fileType,
                studyJobFileId: artifact.studyJobFileId,
                byteLength: artifact.encryptedBody.byteLength,
                manifestEntryCount: Object.keys(reader.manifest.files).length,
                failedEntryIndex: readingEntries ? entries.length : null,
                keyUnwraps: readingEntries ? await allWrapsUnwrap(reader, privateKey, fingerprint) : null,
            }
            // A breadcrumb, so it reaches whichever caller captures the error.
            Sentry.addBreadcrumb({ category: 'results-archive', level: 'error', data: diagnostics })
            throw new ArchiveIntegrityError(ARCHIVE_INTEGRITY_MESSAGE, { cause: err }, diagnostics)
        }
        throw err
    }
}

// proveKey skips the unwrap for a reviewer, so a bad wrap and a damaged body fail the read with the
// same error. Unwrapping again here tells them apart.
async function allWrapsUnwrap(reader: ResultsReader, privateKey: ArrayBuffer, fingerprint: string) {
    try {
        for (const file of Object.values(reader.manifest.files)) {
            const crypt = file.keys[fingerprint]?.crypt
            if (!crypt) return false
            await unwrapAesKey(crypt, privateKey, CURRENT_CIPHER)
        }
        return true
    } catch {
        return false
    }
}

// A reviewer is a manifest recipient, so the fingerprint alone decides; skipping the unwrap keeps a
// tampered wrap of a listed key an integrity error. A researcher's wraps are spliced in under
// whatever fingerprint they enter, so only the unwrap can tell their wrong key apart.
async function proveKey(
    reader: ResultsReader,
    privateKey: ArrayBuffer,
    fingerprint: string,
    recipientKeys: Record<string, string>,
) {
    await reader.decode()
    const [file] = Object.values(reader.manifest.files)
    if (!file) return

    const isListed = fingerprint in file.keys
    const isManifestRecipient = Object.keys(recipientKeys).length === 0
    if (!isListed) {
        if (isManifestRecipient) throw new WrongKeyError('Key is not a recipient of these results')
        // The server sent wraps for this artifact but none for this file: a manifest/row mismatch,
        // not the user's key, so leave it to the catch above to classify.
        throw new Error(`no wrapped key for ${fingerprint}`)
    }
    if (isManifestRecipient) return

    try {
        await unwrapAesKey(file.keys[fingerprint].crypt, privateKey, CURRENT_CIPHER)
    } catch (err) {
        throw new WrongKeyError('Key is not a recipient of these results', { cause: err })
    }
}

export async function fingerprintOfPrivateKey(pem: string): Promise<string> {
    return fingerprintPublicKeyFromPrivateKey(await privateKeyFromBuffer(pemToArrayBuffer(pem)))
}

export async function decryptJobFiles(
    encryptedFiles: EncryptedJobFile[],
    privateKey: string,
    jobId: string,
): Promise<JobFileInfo[]> {
    let fingerprint = ''
    let privateKeyBuffer: ArrayBuffer
    try {
        privateKeyBuffer = pemToArrayBuffer(privateKey)
        fingerprint = await fingerprintOfPrivateKey(privateKey)
    } catch (err) {
        throw new KeyParseError('Invalid key data, check that key was copied successfully', { cause: err })
    }
    try {
        const files: JobFileInfo[] = []
        for (const artifact of encryptedFiles) {
            const entries = await readArchive(artifact, privateKeyBuffer, fingerprint, jobId)
            for (const entry of entries) {
                files.push({
                    path: entry.path,
                    contents: entry.contents,
                    rawAesKey: entry.rawAesKey,
                    sourceId: artifact.studyJobFileId,
                    // An already-approved input keeps its type.
                    fileType: ENCRYPTED_TO_APPROVED[artifact.fileType] ?? artifact.fileType,
                })
            }
        }
        return files
    } catch (err) {
        if (err instanceof ArchiveIntegrityError) throw err

        throw new DecryptionError('Private key is not valid for these results, check with your administrator', {
            cause: err,
        })
    }
}

export function useDecryptFiles(options: {
    encryptedFiles: EncryptedJobFile[] | undefined
    /** The job these archives were fetched for. Checked against what each archive claims. */
    jobId: string
    /** Fetches the archives on submit instead, for archives that depend on the key entered. */
    loadEncryptedFiles?: (privateKey: string) => Promise<EncryptedJobFile[]>
    onSuccess: (files: JobFileInfo[], privateKey: string) => void
    onError?: (err: Error) => void
}) {
    const { encryptedFiles, jobId, loadEncryptedFiles, onSuccess, onError } = options

    const form = useForm({
        mode: 'uncontrolled' as const,
        initialValues: { privateKey: '' },
        validate: {
            privateKey: isNotEmpty('Required'),
        },
        validateInputOnChange: true,
    })

    const handleError = (err: Error) => {
        if (err instanceof KeyParseError || err instanceof DecryptionError || err instanceof ArchiveIntegrityError) {
            form.setFieldError('privateKey', err.message)
        }

        // Always reported: a tampered archive is a security signal, not a user mistake.
        if (err instanceof ArchiveIntegrityError) {
            reportMutationError('results failed integrity verification')(err)
        } else if (!onError) {
            reportMutationError('decryption failed')(err)
        }

        onError?.(err)
    }

    const { mutate, isPending } = useMutation({
        // The mutation's variables hold the private key; the default 5-minute gcTime would keep it
        // in the page after the form has gone.
        gcTime: 0,
        mutationFn: async ({ privateKey }: { privateKey: string }) => {
            const files = loadEncryptedFiles ? await loadEncryptedFiles(privateKey) : encryptedFiles
            if (!files) return []
            return decryptJobFiles(files, privateKey, jobId)
        },
        onSuccess: (files, { privateKey }) => onSuccess(files, privateKey),
        onError: handleError,
    })

    const decrypt = (privateKey: string) => mutate({ privateKey })

    return { decrypt, isPending, form }
}
