import { NextResponse } from 'next/server'
import { requireQaAuth, requireAdminOfOrgs, findQaInvites, deleteQaInvite } from '@/server/qa-cleanup'
import { qaErrorResponse, qaRefusedResponse } from '../../responses'
import { auditQaOperation } from '../../audit'
import { currentDb } from '@/server/request-context'

// The `inviteId` segment accepts an invite id or a URL-encoded email address; the email form
// revokes every open invite to that address.
export const DELETE = async (_req: Request, { params }: { params: Promise<{ inviteId: string }> }) => {
    const executor = currentDb()
    const auth = await requireQaAuth()
    if (!auth.ok) {
        return NextResponse.json({ error: auth.message }, { status: auth.status })
    }

    const { inviteId } = await params
    try {
        // Resolved first so a 404/non-QA target is rejected before an attempt is audited.
        const invites = await findQaInvites(executor, inviteId)
        const entryFor = (invite: (typeof invites)[number]) =>
            ({
                actorUserId: auth.user.id,
                eventType: 'DELETED',
                recordType: 'USER',
                recordId: invite.id,
                metadata: { email: invite.email, orgSlug: invite.orgSlug, invite: true },
            }) as const

        // Every org the request reaches is a target, as on POST: an org admin must not
        // revoke another org's invites by naming the address they share.
        const authorized = await requireAdminOfOrgs(executor, auth, [...new Set(invites.map((i) => i.orgSlug))])
        if (!authorized.ok) {
            return await qaRefusedResponse(entryFor(invites[0]), authorized)
        }

        for (const invite of invites) {
            await auditQaOperation(entryFor(invite), () => deleteQaInvite(executor, invite.id))
        }
        return NextResponse.json({ deleted: invites.map((invite) => invite.id) })
    } catch (error) {
        return qaErrorResponse(error)
    }
}
