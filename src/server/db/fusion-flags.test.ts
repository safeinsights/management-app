import { describe, expect, it } from 'vitest'
import { db } from '@/database'
import { faker, insertTestOrg } from '@/tests/unit.helpers'
import { fusionEnabledEnclaves, fusionEnabledOrgIds, isFusionEnabledOrg, setOrgFusionEnabled } from './fusion-flags'

const insertOrg = (type: 'enclave' | 'lab') => insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type })

describe('fusion flags', () => {
    it('treats an org without the setting as not enabled', async () => {
        const org = await insertOrg('enclave')

        expect(await isFusionEnabledOrg(db, org.id)).toBe(false)
        expect(await fusionEnabledOrgIds(db, [org.id])).toEqual([])
    })

    it('enables and disables one org without touching its other settings', async () => {
        const org = await insertOrg('enclave')
        const before = await db.selectFrom('org').select('settings').where('id', '=', org.id).executeTakeFirstOrThrow()

        await setOrgFusionEnabled(db, { orgId: org.id, enabled: true })
        expect(await isFusionEnabledOrg(db, org.id)).toBe(true)

        const enabled = await db.selectFrom('org').select('settings').where('id', '=', org.id).executeTakeFirstOrThrow()
        expect(enabled.settings).toEqual({ ...(before.settings as object), fusionEnabled: true })

        await setOrgFusionEnabled(db, { orgId: org.id, enabled: false })
        expect(await isFusionEnabledOrg(db, org.id)).toBe(false)
    })

    it('returns only the enabled ids, and nothing for an empty list', async () => {
        const [enabledLab, otherLab] = [await insertOrg('lab'), await insertOrg('lab')]
        await setOrgFusionEnabled(db, { orgId: enabledLab.id, enabled: true })

        expect(await fusionEnabledOrgIds(db, [enabledLab.id, otherLab.id])).toEqual([enabledLab.id])
        expect(await fusionEnabledOrgIds(db, [])).toEqual([])
    })

    it('lists enabled enclaves and leaves out enabled labs', async () => {
        const [enclave, lab, plainEnclave] = [
            await insertOrg('enclave'),
            await insertOrg('lab'),
            await insertOrg('enclave'),
        ]
        await setOrgFusionEnabled(db, { orgId: enclave.id, enabled: true })
        await setOrgFusionEnabled(db, { orgId: lab.id, enabled: true })

        const ids = (await fusionEnabledEnclaves(db)).map((org) => org.id)
        expect(ids).toContain(enclave.id)
        expect(ids).not.toContain(lab.id)
        expect(ids).not.toContain(plainEnclave.id)
    })

    it('reports a missing org as undefined', async () => {
        expect(await setOrgFusionEnabled(db, { orgId: faker.string.uuid(), enabled: true })).toBeUndefined()
    })
})
