import { describe, expect, it } from '@/tests/unit.helpers'
import { semgrepRulesetChangePayloadSchema } from './change'
import { SEED_AUTHOR, seedPublishMessage, seedPublishTarget } from './seed-message'

describe('seedPublishMessage', () => {
    it('is a publish the change job accepts, requested by the seed', () => {
        const requestId = crypto.randomUUID()
        const message = seedPublishMessage('v1', requestId, new Date().toISOString())

        expect(message.job).toBe('semgrep-ruleset-change')
        expect(semgrepRulesetChangePayloadSchema.parse(message.payload)).toMatchObject({
            kind: 'publish',
            version: 'v1',
            requestId,
            requestedBy: SEED_AUTHOR,
        })
    })
})

describe('seedPublishTarget', () => {
    const queueUrl = 'https://sqs.test/jobs'

    it('stays silent outside a deployed Migrator', () => {
        expect(seedPublishTarget({})).toEqual({ send: false, reason: null })
    })

    it('skips a PR preview database', () => {
        expect(
            seedPublishTarget({ ENVIRONMENT_ID: 'dev', MIGRATION_TARGET: 'pr-preview', JOB_QUEUE_URL: queueUrl }),
        ).toEqual({ send: false, reason: 'PR preview database' })
    })

    it('skips a Migrator that does not have the iac follow-up yet', () => {
        const target = seedPublishTarget({ ENVIRONMENT_ID: 'staging' })
        expect(target.send).toBe(false)
        expect(target).toMatchObject({ reason: expect.stringContaining('staging Migrator has no job queue yet') })
    })

    it('skips an environment database when the queue URL is missing', () => {
        const target = seedPublishTarget({ ENVIRONMENT_ID: 'dev', MIGRATION_TARGET: 'environment' })
        expect(target).toMatchObject({ send: false, reason: expect.stringContaining('no job queue yet') })
    })

    it('sends for an environment database with a job queue', () => {
        expect(
            seedPublishTarget({ ENVIRONMENT_ID: 'dev', MIGRATION_TARGET: 'environment', JOB_QUEUE_URL: queueUrl }),
        ).toEqual({ send: true, queueUrl })
    })
})
