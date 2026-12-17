import { describe, expect, it, vi } from 'vitest'
import { db } from '@/database'
import { isActionError } from '@/lib/errors'
import logger from '@/lib/logger'
import { isFusionEnabledOrg } from '@/server/db/fusion-flags'
import { actionResult, faker, insertTestOrg, mockSessionWithTestData } from '@/tests/unit.helpers'
import { setOrgFusionEnabledAction } from './fusion-flags.actions'

const insertOrg = (type: 'enclave' | 'lab') => insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type })

describe('setOrgFusionEnabledAction', () => {
    it('lets an SI admin enable and disable fusion for an enclave and for a lab', async () => {
        const [enclave, lab] = [await insertOrg('enclave'), await insertOrg('lab')]
        await mockSessionWithTestData({ isSiAdmin: true })

        for (const org of [enclave, lab]) {
            expect(actionResult(await setOrgFusionEnabledAction({ orgId: org.id, enabled: true }))).toEqual({
                id: org.id,
                fusionEnabled: true,
            })
            expect(await isFusionEnabledOrg(db, org.id)).toBe(true)

            actionResult(await setOrgFusionEnabledAction({ orgId: org.id, enabled: false }))
            expect(await isFusionEnabledOrg(db, org.id)).toBe(false)
        }
    })

    it('records who changed the setting', async () => {
        const enclave = await insertOrg('enclave')
        const { user } = await mockSessionWithTestData({ isSiAdmin: true })

        actionResult(await setOrgFusionEnabledAction({ orgId: enclave.id, enabled: true }))

        const rows = await db.selectFrom('audit').selectAll('audit').where('recordId', '=', enclave.id).execute()
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
            eventType: 'UPDATED',
            recordType: 'ORG',
            userId: user.id,
            metadata: { fusionEnabled: true },
        })
    })

    it('refuses an org admin, who must not be able to enable fusion for their own org', async () => {
        const enclave = await insertOrg('enclave')
        await mockSessionWithTestData({ orgSlug: enclave.slug, orgType: 'enclave', isAdmin: true })
        vi.spyOn(logger, 'error').mockImplementation(() => undefined)

        const result = await setOrgFusionEnabledAction({ orgId: enclave.id, enabled: true })

        expect(isActionError(result)).toBe(true)
        expect(await isFusionEnabledOrg(db, enclave.id)).toBe(false)
    })

    it('reports an unknown org', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })

        expect(isActionError(await setOrgFusionEnabledAction({ orgId: faker.string.uuid(), enabled: true }))).toBe(true)
    })
})
