import { SendMessageCommand } from '@aws-sdk/client-sqs'
import type { Kysely } from 'kysely'
import { describe, expect, it, vi } from '@/tests/unit.helpers'
import { stubJobQueue } from '@/tests/job-queue.helpers'
import { semgrepRulesetChangePayloadSchema } from '@/server/semgrep-rulesets/change'
import { SEED_AUTHOR } from '@/server/semgrep-rulesets/seed-message'
import { up } from './migrations/1796071445862_publish_semgrep_seed'

// The migration never touches the database.
const db = {} as Kysely<unknown>

// vitest.setup.ts loads a local .env, so each case sets or clears both variables the guard reads.
const deployedAs = (environmentId: string | undefined, migrationTarget: string | undefined) => {
    const sqs = stubJobQueue()
    vi.stubEnv('ENVIRONMENT_ID', environmentId)
    vi.stubEnv('MIGRATION_TARGET', migrationTarget)
    return sqs
}

describe('publish_semgrep_seed migration', () => {
    it('queues one publish of v1 by the seed from an environment Migrator', async () => {
        const sqs = deployedAs('dev', 'environment')

        await up(db)

        const calls = sqs.commandCalls(SendMessageCommand)
        expect(calls).toHaveLength(1)
        const input = calls[0].args[0].input
        expect(input.QueueUrl).toBe('https://sqs.test/jobs')
        const message = JSON.parse(input.MessageBody!)
        expect(message.job).toBe('semgrep-ruleset-change')
        expect(semgrepRulesetChangePayloadSchema.parse(message.payload)).toMatchObject({
            kind: 'publish',
            version: 'v1',
            requestedBy: SEED_AUTHOR,
        })
    })

    it('sends nothing for a PR preview database', async () => {
        const sqs = deployedAs('dev', 'pr-preview')

        await up(db)

        expect(sqs.commandCalls(SendMessageCommand)).toHaveLength(0)
    })

    it('sends nothing locally, in CI or in tests, where ENVIRONMENT_ID is not set', async () => {
        const sqs = deployedAs(undefined, 'environment')

        await up(db)

        expect(sqs.commandCalls(SendMessageCommand)).toHaveLength(0)
    })

    it('does not fail the release when the send fails', async () => {
        const sqs = deployedAs('dev', 'environment')
        sqs.on(SendMessageCommand).rejects(new Error('queue unreachable'))
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

        await expect(up(db)).resolves.toBeUndefined()
        expect(logged).toHaveBeenCalledWith(expect.stringContaining('queue unreachable'))
        logged.mockRestore()
    })
})
