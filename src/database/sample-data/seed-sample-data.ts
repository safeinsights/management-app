import { sql, type Kysely, type Transaction } from 'kysely'
import type { DB } from '@/database/types'
import { openStudyJob, writeJobStatus } from '../job-status-writer'
import { buildStudyRows, type BuildContext, type EncryptedArtifact, type StudyRows } from './build-rows'
import { encryptFiles, orgRecipients, type Recipient } from './encrypt'
import { personIds, seedCodeEnvScans, seedExtras } from './extras'
import { resolveRefs, resolveTargetRefs } from './refs'
import { deleteSampleStudy } from './reset'
import { studyPath } from './paths'
import type { Upload, Uploader } from './s3'
import type { StudySpec } from './spec'
import { SAMPLE_STUDIES } from './studies'
import { studyId } from './ids'

// rowsOnly: write studies that have files even with no uploader. Unit tests have no bucket.
// fixtureFallback: with no Mars U org, seed the fixed-id openstax test orgs instead. Only where
// the test-users seed runs; a real openstax must never get sample studies.
export type SeedOptions = {
    uploader: Uploader | null
    rowsOnly?: boolean
    fixtureFallback?: boolean
    now?: Date
    specs?: StudySpec[]
    log?: (line: string) => void
}
export type SeedSummary = { written: number; failed: number; missing: string[] }

type Recipients = { enclave: Recipient[]; lab: Recipient[] }

type EncryptedRows = {
    uploads: Upload[]
    files: StudyRows['files']
    recipientKeys: { studyJobFileId: string; filePath: string; fingerprint: string; crypt: string }[]
    fileActivity: {
        studyJobFileId: string
        filePath: string
        userId: string
        orgId: string
        action: 'VIEWED' | 'DOWNLOADED'
        createdAt: Date
    }[]
}

async function encryptArtifacts(
    artifacts: EncryptedArtifact[],
    recipients: Recipients,
    ctx: BuildContext,
): Promise<EncryptedRows> {
    const out: EncryptedRows = { uploads: [], files: [], recipientKeys: [], fileActivity: [] }
    for (const artifact of artifacts) {
        const wrapFor = artifact.sharedWithLab ? [...recipients.enclave, ...recipients.lab] : recipients.enclave
        const unique = [...new Map(wrapFor.map((r) => [r.fingerprint, r])).values()]
        const archive = await encryptFiles(artifact.files, unique, artifact.jobId)
        if (!archive) throw new Error(`no enclave public keys to encrypt ${artifact.name}`)
        out.uploads.push({ path: artifact.path, body: archive.zip, contentType: 'application/zip' })
        out.files.push({
            id: artifact.fileId,
            studyJobId: artifact.jobId,
            name: artifact.name,
            path: artifact.path,
            fileType: artifact.fileType,
            createdAt: artifact.createdAt,
        })

        if (artifact.sharedWithLab) {
            for (const [filePath, byFingerprint] of Object.entries(archive.keys)) {
                for (const { fingerprint } of recipients.lab) {
                    out.recipientKeys.push({
                        studyJobFileId: artifact.fileId,
                        filePath,
                        fingerprint,
                        crypt: byFingerprint[fingerprint],
                    })
                }
            }
        }
        if (artifact.labActivityAt) {
            for (const filePath of Object.keys(archive.keys)) {
                for (const action of ['VIEWED', 'DOWNLOADED'] as const) {
                    out.fileActivity.push({
                        studyJobFileId: artifact.fileId,
                        filePath,
                        userId: ctx.refs.researcherId,
                        orgId: ctx.refs.lab.id,
                        action,
                        createdAt: artifact.labActivityAt,
                    })
                }
            }
        }
    }
    return out
}

// Delete and insert in one transaction, so a study that fails to rebuild keeps its last rows.
async function replaceStudy(trx: Transaction<DB>, rows: StudyRows, encrypted: EncryptedRows) {
    await deleteSampleStudy(trx, rows.study.id)
    await trx.insertInto('study').values(rows.study).execute()
    if (rows.agreement) {
        await trx.insertInto('legalDocument').values(rows.agreement.document).execute()
        await trx.insertInto('legalDocumentVersion').values(rows.agreement.version).execute()
        if (rows.agreement.acknowledgements.length) {
            await trx
                .insertInto('legalDocumentAcknowledgement')
                .values(rows.agreement.acknowledgements)
                .onConflict((oc) => oc.constraint('legal_document_acknowledgement_unique').doNothing())
                .execute()
        }
    }
    await openJobs(trx, rows)
    if (rows.reviews.length) {
        await trx
            .insertInto('studyReview')
            .values(rows.reviews.map((r) => ({ ...r, report: sql`${JSON.stringify(r.report)}::jsonb` })))
            .execute()
    }
    const files = [...rows.files, ...encrypted.files]
    if (files.length) await trx.insertInto('studyJobFile').values(files).execute()
    if (encrypted.recipientKeys.length)
        await trx.insertInto('studyJobFileRecipientKey').values(encrypted.recipientKeys).execute()
    if (encrypted.fileActivity.length)
        await trx.insertInto('studyJobFileActivity').values(encrypted.fileActivity).execute()
    if (rows.proposalComments.length)
        await trx.insertInto('studyProposalComment').values(rows.proposalComments).execute()
    if (rows.reviewComments.length) await trx.insertInto('studyReviewComment').values(rows.reviewComments).execute()
    if (rows.workspaceActivity.length)
        await trx.insertInto('workspaceFileActivity').values(rows.workspaceActivity).execute()
    await insertLastOpened(trx, rows.lastOpened)
}

// openStudyJob writes the INITIATED row itself, at the job's creation time.
async function openJobs(trx: Transaction<DB>, rows: StudyRows) {
    for (const job of rows.jobs) {
        await openStudyJob(trx, job.studyId, { actor: 'qa', id: job.id, createdAt: job.createdAt, at: job.createdAt })
        for (const change of rows.statusChanges) {
            if (change.studyJobId !== job.id || change.status === 'INITIATED') continue
            await writeJobStatus(trx, job.id, change.status, {
                actor: 'qa',
                userId: change.userId,
                at: change.createdAt,
            })
        }
    }
}

async function insertLastOpened(db: Kysely<DB>, rows: StudyRows['lastOpened']) {
    if (!rows.length) return
    await db
        .insertInto('studyLastOpened')
        .values(rows)
        .onConflict((oc) => oc.constraint('study_last_opened_user_study_org_unique').doNothing())
        .execute()
}

async function partyUserIds(db: Kysely<DB>, orgIds: string[]) {
    const rows = await db.selectFrom('orgUser').select('userId').distinct().where('orgId', 'in', orgIds).execute()
    return rows.map((row) => row.userId)
}

// After the commit, so a study that fails to rebuild keeps the files its last rows point to.
async function pruneStudyFolder(
    uploader: Uploader,
    orgSlug: string,
    spec: StudySpec,
    uploads: Upload[],
    log: (line: string) => void,
) {
    const folder = studyPath({ orgSlug, studyId: studyId(spec.n) })
    try {
        await uploader.prune(
            folder,
            uploads.map((upload) => upload.path),
        )
    } catch (error) {
        log(`sample-data: #${spec.n} "${spec.title}" written, but ${folder} not cleared: ${String(error)}`)
    }
}

async function resolveSeedRefs(db: Kysely<DB>, fixtureFallback: boolean) {
    const target = await resolveTargetRefs(db)
    if ('refs' in target || !fixtureFallback) return { ...target, fixture: false }
    return { ...(await resolveRefs(db)), fixture: true }
}

// Re-entrant: each run puts every sample study back to its spec, dated from now. Anything done
// to a sample study since the last run is discarded.
export async function seedSampleData(db: Kysely<DB>, options: SeedOptions): Promise<SeedSummary> {
    const log = options.log ?? console.log // eslint-disable-line no-console
    const summary: SeedSummary = { written: 0, failed: 0, missing: [] }

    const resolved = await resolveSeedRefs(db, options.fixtureFallback ?? false)
    if ('missing' in resolved) {
        log(`sample-data: skipped, not found: ${resolved.missing.join(', ')}`)
        return { ...summary, missing: resolved.missing }
    }
    const { refs } = resolved

    await seedExtras(db, refs)
    // The scans match code envs by the openstax slug. Where Mars U is the target, openstax is a real Data Partner.
    if (resolved.fixture) await seedCodeEnvScans(db)

    const ctx: BuildContext = {
        now: options.now ?? new Date(),
        refs,
        people: personIds(refs),
        members: {
            researcher: await partyUserIds(db, [refs.lab.id]),
            reviewer: await partyUserIds(db, [refs.enclave.id]),
        },
    }
    const recipients: Recipients = {
        enclave: await orgRecipients(db, [refs.enclave.id]),
        lab: await orgRecipients(db, [refs.lab.id]),
    }

    for (const spec of options.specs ?? SAMPLE_STUDIES) {
        try {
            const rows = buildStudyRows(spec, ctx)
            const encrypted = await encryptArtifacts(rows.encrypted, recipients, ctx)
            const uploads = [...rows.uploads, ...encrypted.uploads]
            if (options.uploader) {
                for (const upload of uploads) await options.uploader.put(upload)
            } else if (uploads.length && !options.rowsOnly) {
                throw new Error('it has files and BUCKET_NAME is not set')
            }
            // eslint-disable-next-line no-restricted-syntax -- runs in the migrator, outside any request context
            await db.transaction().execute((trx) => replaceStudy(trx, rows, encrypted))
            summary.written++
            if (options.uploader) await pruneStudyFolder(options.uploader, refs.enclave.slug, spec, uploads, log)
        } catch (error) {
            summary.failed++
            log(`sample-data: #${spec.n} "${spec.title}" not written: ${String(error)}`)
        }
    }

    log(`sample-data: ${summary.written} written to ${refs.enclave.slug}, ${summary.failed} failed`)
    return summary
}
