import type { APIRequestContext } from '@playwright/test'
import { E2E_QA_BEARER } from '../common.helpers'

// The QA provisioning routes (src/app/api/qa/*) and the SI-admin user delete. Under the fake Clerk any
// bearer resolves to the SI admin; the deployed tier passes a provider that mints a real, short-lived
// Clerk session JWT per call. Each method returns the raw response.

export type QaInviteBody = { email: string; orgSlug: string; isAdmin?: boolean }

export type QaUserUpdate = {
    orgs?: { slug: string; isAdmin?: boolean }[]
    publicKey?: string
    password?: string
}

export type QaStudyStatus = 'APPROVED' | 'ARCHIVED' | 'CHANGE-REQUESTED' | 'DRAFT' | 'PENDING-REVIEW' | 'REJECTED'

export type QaJobStatus =
    | 'CODE-APPROVED'
    | 'CODE-CHANGES-REQUESTED'
    | 'CODE-SCANNED'
    | 'CODE-SUBMITTED'
    | 'FILES-APPROVED'
    | 'FILES-REJECTED'
    | 'INITIATED'
    | 'JOB-ERRORED'
    | 'JOB-PACKAGING'
    | 'JOB-PROVISIONING'
    | 'JOB-READY'
    | 'JOB-RUNNING'
    | 'RESULTS-VIEWED'
    | 'RUN-COMPLETE'

// Plaintext artifacts: the route encrypts them to the reviewing org's enrolled keys.
export type QaStudyStateUpdate = {
    studyStatus?: QaStudyStatus
    jobStatus?: QaJobStatus
    result?: { name: string; content: string | Buffer }
    log?: { name: string; content: string | Buffer }
}

export type BearerProvider = string | (() => Promise<string>)

export function createQaClient(request: APIRequestContext, bearer: BearerProvider = E2E_QA_BEARER) {
    const headers = async () => ({ Authorization: `Bearer ${typeof bearer === 'string' ? bearer : await bearer()}` })

    return {
        invite: async (body: QaInviteBody) => request.post('/api/qa/invites', { headers: await headers(), data: body }),
        deleteInvite: async (idOrEmail: string) =>
            request.delete(`/api/qa/invites/${encodeURIComponent(idOrEmail)}`, { headers: await headers() }),
        patchUser: async (idOrEmail: string, body: QaUserUpdate) =>
            request.patch(`/api/qa/users/${encodeURIComponent(idOrEmail)}`, { headers: await headers(), data: body }),
        deleteUser: async (idOrEmail: string) =>
            request.delete(`/api/qa/users/${encodeURIComponent(idOrEmail)}`, { headers: await headers() }),
        deleteStudy: async (studyId: string) =>
            request.delete(`/api/qa/studies/${studyId}`, { headers: await headers() }),
        setStudyState: async (studyId: string, update: QaStudyStateUpdate) => {
            const multipart: Record<string, string | { name: string; mimeType: string; buffer: Buffer }> = {}
            if (update.studyStatus) multipart.studyStatus = update.studyStatus
            if (update.jobStatus) multipart.jobStatus = update.jobStatus
            for (const key of ['result', 'log'] as const) {
                const file = update[key]
                if (!file) continue
                multipart[key] = {
                    name: file.name,
                    mimeType: 'application/octet-stream',
                    buffer: Buffer.from(file.content),
                }
            }
            return request.patch(`/api/qa/studies/${studyId}/status`, { headers: await headers(), multipart })
        },
        // Not QA-guarded: deletes a real account, which is why it lives under /api/admin.
        adminDeleteUser: async (userId: string) =>
            request.delete(`/api/admin/users/${encodeURIComponent(userId)}`, { headers: await headers() }),
    }
}

export type QaClient = ReturnType<typeof createQaClient>
