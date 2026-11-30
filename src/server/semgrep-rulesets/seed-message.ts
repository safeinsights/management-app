// Runtime imports stay relative or type-only: the seed-publish migration imports this module, and
// kysely-ctl does not resolve '@/' while the migrator Lambda bundles each migration alone.
import type { RulesetPerson } from '../../../services/semgrep-runner/protocol'
import type { JobMessage } from '../jobs/registry'

export const SEED_AUTHOR: RulesetPerson = { userId: null, name: 'OTTER-910 seed' }

export function seedPublishMessage(version: string, requestId: string, requestedAt: string): JobMessage {
    return {
        job: 'semgrep-ruleset-change',
        payload: { kind: 'publish', version, requestId, requestedBy: SEED_AUTHOR, requestedAt },
    }
}

export type SeedPublishTarget = { send: true; queueUrl: string } | { send: false; reason: string | null }

// The iac Migrator sets MIGRATION_TARGET and JOB_QUEUE_URL; without ENVIRONMENT_ID this is local, CI or a test.
export function seedPublishTarget(env: Record<string, string | undefined>): SeedPublishTarget {
    if (!env.ENVIRONMENT_ID) return { send: false, reason: null }
    if (env.MIGRATION_TARGET === 'pr-preview') return { send: false, reason: 'PR preview database' }
    if (env.MIGRATION_TARGET !== 'environment' || !env.JOB_QUEUE_URL) {
        return {
            send: false,
            reason: `the ${env.ENVIRONMENT_ID} Migrator has no job queue yet (iac OTTER-910 follow-up not deployed); publish v1 with a later migration`,
        }
    }
    return { send: true, queueUrl: env.JOB_QUEUE_URL }
}
