'use server'

import { z } from 'zod'
import { ActionFailure } from '@/lib/errors'
import { Action } from '@/server/actions/action'
import { setOrgFusionEnabled } from '@/server/db/fusion-flags'
import { audit } from '@/server/events'

// SI admins only: the flag decides which organizations may take part in a fusion study.
export const setOrgFusionEnabledAction = new Action('setOrgFusionEnabledAction', { performsMutations: true })
    .params(z.object({ orgId: z.uuid(), enabled: z.boolean() }))
    .requireAbilityTo('manage', 'all')
    .handler(async ({ db, session, params: { orgId, enabled } }) => {
        const org = await setOrgFusionEnabled(db, { orgId, enabled })
        if (!org) throw new ActionFailure({ org: 'was not found' })

        await audit(
            {
                eventType: 'UPDATED',
                userId: session.user.id,
                recordType: 'ORG',
                recordId: org.id,
                metadata: { fusionEnabled: enabled },
            },
            db,
        )
        return { id: org.id, fusionEnabled: enabled }
    })
