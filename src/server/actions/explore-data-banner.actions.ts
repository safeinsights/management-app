'use server'

import { EXPLORE_DATA_BANNER_SUBJECT } from '@/lib/audit-subjects'
import { onUserViewed } from '@/server/events'
import { Action } from '@/server/actions/action'

/**
 * Records that this researcher has now been shown Step 2's "Explore example data" banner, which the
 * design shows once per user. No userId param, as with the Submit code FAQ: the row is always the
 * caller's own.
 */
export const markExploreDataBannerSeenAction = new Action('markExploreDataBannerSeenAction', {
    performsMutations: true,
})
    .middleware(async ({ session }) => ({ id: session?.user.id }))
    .requireAbilityTo('update', 'User')
    .handler(async ({ session, db }) => {
        await onUserViewed({ db, userId: session.user.id, subject: EXPLORE_DATA_BANNER_SUBJECT })
    })
