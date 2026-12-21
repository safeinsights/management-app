import { describe, expect, it } from 'vitest'
import { db } from '@/database'
import { insertTestFusionStudy } from '@/tests/fusion.helpers'
import { insertTestStudyJobData, seedAcknowledgedStudyAgreement } from '@/tests/unit.helpers'
import { scopeFromStudyId, scopeFromVersionId } from './legal-document-scope'

const versionOf = async (studyId: string) =>
    (
        await db
            .selectFrom('legalDocumentVersion')
            .innerJoin('legalDocument', 'legalDocument.id', 'legalDocumentVersion.legalDocumentId')
            .select('legalDocumentVersion.id')
            .where('legalDocument.studyId', '=', studyId)
            .executeTakeFirstOrThrow()
    ).id

describe('who a study agreement binds', () => {
    it('includes every Data Partner of a fusion study, so a source reviewer can acknowledge it', async () => {
        const fusion = await insertTestFusionStudy()
        await seedAcknowledgedStudyAgreement(fusion.studyId)
        const parties = [fusion.destination.org.id, fusion.source.org.id]

        const byStudy = await scopeFromStudyId({ params: { studyId: fusion.studyId }, db })
        expect(byStudy.audienceOrgIds).toEqual(expect.arrayContaining(parties))

        const versionId = await versionOf(fusion.studyId)
        const byVersion = await scopeFromVersionId({ params: { versionId }, db })
        expect(byVersion.audienceOrgIds).toEqual(expect.arrayContaining(parties))
    })

    it('stays the Data Partner and the lab for an ordinary study', async () => {
        const { study, org } = await insertTestStudyJobData()

        const scope = await scopeFromStudyId({ params: { studyId: study.id }, db })

        expect(scope.audienceOrgIds).toEqual([org.id, study.submittedByOrgId])
    })
})
