import { db } from '@/database'
import type { LegalDocumentType } from '@/database/types'
import { pathForLegalDocumentVersion } from '@/lib/paths'
import { findOrCreateLegalDocument, writeStudyAgreementVersion } from '@/server/db/legal-document'
import { v7 as uuidv7 } from 'uuid'

// Legal documents are global singletons, so version counts assert on database-wide state.
// Keep the delete order, or the foreign keys refuse and concurrent suites deadlock.
export const resetLegalDocuments = async () => {
    await db.deleteFrom('legalDocumentAcknowledgement').execute()
    await db.deleteFrom('legalDocumentVersion').execute()
    await db.deleteFrom('legalDocument').execute()
}

type InsertTestStudyAgreementOptions = {
    studyId: string
    versionNumber?: number
    /** Unpublished versions are drafts, which oblige nobody. */
    published?: boolean
}

// Written directly, not through the admin action, which would replace the session mid-fixture.
export const insertTestStudyAgreement = async ({
    studyId,
    versionNumber = 1,
    published = true,
}: InsertTestStudyAgreementOptions) => {
    const { researcherId } = await db
        .selectFrom('study')
        .select('researcherId')
        .where('id', '=', studyId)
        .executeTakeFirstOrThrow()

    return await writeStudyAgreementVersion(db, {
        studyId,
        publishedBy: researcherId,
        signedAt: '2026-01-01',
        versionNumber,
        published,
    })
}

type InsertTestLegalDocumentOptions = {
    type: Exclude<LegalDocumentType, 'SLA'>
    publishedBy: string
    /** Set for a ropa/dopa; tos/pn are global. */
    orgId?: string
    versionNumber?: number
}

// A published tos/pn/ropa/dopa written directly, so a test owes one without stubbing the S3 upload.
export const insertTestLegalDocument = async ({
    type,
    publishedBy,
    orgId,
    versionNumber = 1,
}: InsertTestLegalDocumentOptions) => {
    const { id: legalDocumentId } = await findOrCreateLegalDocument(db, { type, orgId })
    const versionId = uuidv7()
    return await db
        .insertInto('legalDocumentVersion')
        .values({
            id: versionId,
            legalDocumentId,
            versionNumber,
            fileName: orgId ? 'agreement.pdf' : `${type.toLowerCase()}.md`,
            format: orgId ? 'pdf' : 'markdown',
            filePath: pathForLegalDocumentVersion({ type, legalDocumentId, versionId }),
            publishedAt: new Date(),
            publishedBy,
            signedAt: orgId ? '2026-01-01' : null,
        })
        .returningAll()
        .executeTakeFirstOrThrow()
}

// A real agreement plus its acknowledgements, rather than marking fixtures test studies: otherwise
// the default fixture is the one that bypasses the gate. Callable again after a test mints another
// session user, since the unique constraint absorbs the acks already written.
export const seedAcknowledgedStudyAgreement = async (studyId: string) => {
    const study = await db
        .selectFrom('study')
        .leftJoin('legalDocument', (join) =>
            join.onRef('legalDocument.studyId', '=', 'study.id').on('legalDocument.type', '=', 'SLA'),
        )
        .leftJoin('legalDocumentVersion', 'legalDocumentVersion.legalDocumentId', 'legalDocument.id')
        .select([
            'study.orgId as dataPartnerId',
            'study.submittedByOrgId as researchLabId',
            'legalDocumentVersion.id as versionId',
        ])
        .where('study.id', '=', studyId)
        .orderBy('legalDocumentVersion.versionNumber', (ob) => ob.desc().nullsLast())
        .executeTakeFirst()
    if (!study) throw new Error(`seedAcknowledgedStudyAgreement: no study ${studyId}`)

    // Reuses the study's agreement when it already has one, so a test that mints a second session
    // user can call this again to acknowledge on their behalf.
    const versionId = study.versionId ?? (await insertTestStudyAgreement({ studyId })).id

    const parties = await db
        .selectFrom('orgUser')
        .select('userId')
        .distinct()
        .where((eb) =>
            eb.or([
                eb('orgId', 'in', [study.dataPartnerId, study.researchLabId]),
                // Every Data Partner of a fusion study is a party to its agreement.
                eb(
                    'orgId',
                    'in',
                    eb.selectFrom('fusionStudyOrg').select('fusionStudyOrg.orgId').where('studyId', '=', studyId),
                ),
            ]),
        )
        .execute()

    if (!parties.length) return

    await db
        .insertInto('legalDocumentAcknowledgement')
        .values(parties.map(({ userId }) => ({ legalDocumentVersionId: versionId, userId })))
        .onConflict((oc) => oc.constraint('legal_document_acknowledgement_unique').doNothing())
        .execute()
}
