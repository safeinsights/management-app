'use server'

import { z } from 'zod'
import logger from '@/lib/logger'
import { ActionFailure } from '@/lib/errors'
import { Action } from '@/server/actions/action'
import { setOrgFusionEnabled } from '@/server/db/fusion-flags'

// SI admins only: the flag decides which organizations may take part in a fusion study.
export const setOrgFusionEnabledAction = new Action('setOrgFusionEnabledAction', { performsMutations: true })
    .params(z.object({ orgId: z.uuid(), enabled: z.boolean() }))
    .requireAbilityTo('manage', 'all')
    .handler(async ({ db, session, params: { orgId, enabled } }) => {
        const org = await setOrgFusionEnabled(db, { orgId, enabled })
        if (!org) throw new ActionFailure({ org: 'was not found' })

        logger.info(`fusion ${enabled ? 'enabled' : 'disabled'} for org ${org.slug} by user ${session.user.id}`)
        return { id: org.id, fusionEnabled: enabled }
    })
