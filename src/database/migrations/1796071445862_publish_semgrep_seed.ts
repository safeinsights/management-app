import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs'
import type { Kysely } from 'kysely'
import { seedPublishMessage, seedPublishTarget } from '../../server/semgrep-rulesets/seed-message'

// OTTER-910: asks the JobWorker to gate and publish the seeded Semgrep ruleset v1, once per environment.
// Never throws: a failed deploy does not roll back reliably, and a missed seed is fixed by a later migration.
export async function up(_db: Kysely<unknown>): Promise<void> {
    // eslint-disable-next-line no-restricted-syntax -- runs in the Migrator bundle, which cannot load @/server/config
    const target = seedPublishTarget(process.env)
    if (!target.send) {
        if (target.reason) console.warn(`Semgrep seed publish skipped: ${target.reason}`)
        return
    }
    // The SDK waits forever by default; a stalled NAT path must not hold the migration batch until the
    // Migrator times out and fails the release.
    const sqs = new SQSClient({ maxAttempts: 2, requestHandler: { connectionTimeout: 5_000, requestTimeout: 10_000 } })
    try {
        const message = seedPublishMessage('v1', crypto.randomUUID(), new Date().toISOString())
        await sqs.send(new SendMessageCommand({ QueueUrl: target.queueUrl, MessageBody: JSON.stringify(message) }))
    } catch (error) {
        console.error(`Semgrep seed publish not queued, publish v1 with a later migration: ${String(error)}`)
    }
}
