import { HeadBucketCommand } from '@aws-sdk/client-s3'
import { sql } from '@/database'
import logger from '@/lib/logger'
import { withTimeout } from '@/lib/with-timeout'
import { getS3Client, s3BucketName } from '@/server/aws'
import { env } from '@/server/config'
import { currentDb } from '@/server/request-context'

const CHECK_TIMEOUT_MS = 3_000

const DEPENDENCY_CHECKS: Record<'database' | 's3', () => Promise<unknown>> = {
    database: () => sql`select 1`.execute(currentDb()),
    s3: () => getS3Client().send(new HeadBucketCommand({ Bucket: s3BucketName() })),
}

type Dependency = keyof typeof DEPENDENCY_CHECKS

export type HealthReport = {
    status: 'ok' | 'error'
    release: { tag: string | null; sha: string | null }
    failing: Dependency[]
}

const isFailing = async (name: Dependency) => {
    try {
        await withTimeout(DEPENDENCY_CHECKS[name](), CHECK_TIMEOUT_MS, `${name} health check timed out`)
        return false
    } catch (err) {
        logger.warn(`health check failed for ${name}`, err)
        return true
    }
}

export async function checkHealth(): Promise<HealthReport> {
    const names = Object.keys(DEPENDENCY_CHECKS) as Dependency[]
    const results = await Promise.all(names.map(isFailing))
    const failing = names.filter((_, i) => results[i])

    return {
        status: failing.length ? 'error' : 'ok',
        release: { tag: env.RELEASE_TAG ?? null, sha: env.RELEASE_SHA ?? null },
        failing,
    }
}
