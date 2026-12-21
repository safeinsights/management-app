import { throwNotFound } from '@/lib/errors'
import logger from '@/lib/logger'
import { z } from 'zod'
import { createWebhookHandler } from '../webhook-handler'
import { currentDb } from '@/server/request-context'

const schema = z.object({
    codeEnvId: z.string(),
    status: z.enum(['SCAN-RUNNING', 'SCAN-COMPLETE', 'SCAN-FAILED']),
    plaintextLog: z.string().optional(),
})

export const POST = createWebhookHandler({
    route: '/api/services/code-env-scan-results',
    schema,
    entityNotFoundMessage: 'code-env-not-found',
    // An admin can delete a code environment while its scan is still queued (MANAGEMENT-APP-1HZX).
    entityMayBeDeleted: true,
    handler: async (body) => {
        const executor = currentDb()
        await executor
            .selectFrom('orgCodeEnv')
            .where('orgCodeEnv.id', '=', body.codeEnvId)
            .select('orgCodeEnv.id')
            .executeTakeFirstOrThrow(throwNotFound(`code environment ${body.codeEnvId}`))

        if (body.status === 'SCAN-RUNNING') {
            await executor
                .insertInto('codeScan')
                .values({ codeEnvId: body.codeEnvId, status: 'SCAN-RUNNING' })
                .execute()
            return
        }

        const result = await executor
            .updateTable('codeScan')
            .set({ status: body.status, results: body.plaintextLog ?? null })
            .where('codeEnvId', '=', body.codeEnvId)
            .where('status', '=', 'SCAN-RUNNING')
            .executeTakeFirst()

        if (!result || !result.numUpdatedRows) {
            logger.error(
                `code-env-scan-results: received ${body.status} for codeEnvId=${body.codeEnvId} but no SCAN-RUNNING row found`,
            )
            await executor
                .insertInto('codeScan')
                .values({ codeEnvId: body.codeEnvId, status: body.status, results: body.plaintextLog ?? null })
                .execute()
        }
    },
})
