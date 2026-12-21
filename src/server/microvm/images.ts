import { createHash, randomUUID } from 'node:crypto'
import type { DBExecutor } from '@/database'
import type { MicrovmImageStatus } from '@/database/types'
import logger from '@/lib/logger'
import { ActionFailure } from '@/server/actions/action'
import { triggerMicrovmImageBuild } from '@/server/aws'
import { fetchCodeEnvForStudyId } from '@/server/db/queries'
import { SIMULATE_CODE_BUILD } from '@/server/config'
import { getMicrovmConfig, type MicrovmConfig } from './config'

// iac's build job names the MicroVM image and the ECR tag with this, so it cannot change alone.
export const urlHash = (url: string) => createHash('sha256').update(url).digest('hex').slice(0, 16)

export const IN_PROGRESS_STATUSES: MicrovmImageStatus[] = ['IMAGE-PENDING', 'IMAGE-RUNNING']

// The error of a build that never started, so nothing ran that an administrator could fix.
const BUILD_NOT_STARTED = 'BUILD_NOT_STARTED'

/**
 * Takes the right to build a url's image on a layer. An attempt id means the caller must start the
 * build and pass the id to it; null means no build.
 *
 * The row is the lock: one build for each url at a time, however many code environments name it.
 * A url already attempted on this layer is left alone, built or failed, unless the caller asks to
 * rebuild: the tag can name new content in the registry, which only a new build picks up. The
 * usable version stays in the row, so launches continue during a rebuild.
 */
export async function claimImageBuild(
    db: DBExecutor,
    url: string,
    layerHash: string,
    opts: { rebuild?: boolean } = {},
): Promise<string | null> {
    const buildAttemptId = randomUUID()
    const inserted = await db
        .insertInto('microvmImage')
        .values({ url, status: 'IMAGE-PENDING', attemptedLayerHash: layerHash, buildAttemptId })
        .onConflict((oc) => oc.column('url').doNothing())
        .returning('id')
        .executeTakeFirst()
    if (inserted) return buildAttemptId

    const updated = await db
        .updateTable('microvmImage')
        .set({
            status: 'IMAGE-PENDING',
            attemptedLayerHash: layerHash,
            buildAttemptId,
            error: null,
            updatedAt: new Date(),
        })
        .where('url', '=', url)
        .where('status', 'not in', IN_PROGRESS_STATUSES)
        .$if(!opts.rebuild, (qb) => qb.where('attemptedLayerHash', 'is distinct from', layerHash))
        .returning('id')
        .executeTakeFirst()
    return updated ? buildAttemptId : null
}

/** Claims and starts a build. True when a build was started. */
export async function startImageBuild(
    db: DBExecutor,
    url: string,
    config: MicrovmConfig,
    opts: { rebuild?: boolean } = {},
): Promise<boolean> {
    const buildAttemptId = await claimImageBuild(db, url, config.layerHash, opts)
    if (!buildAttemptId) return false
    try {
        await triggerMicrovmImageBuild({
            url,
            buildAttemptId,
            urlHash: urlHash(url),
            layerHash: config.layerHash,
            layerSourceUri: config.layerSourceUri,
        })
        return true
    } catch (err) {
        logger.error('Failed to start a MicroVM image build', err, { url })
        // No job exists to report this, and clearing the attempt lets the reconcile start it again.
        await db
            .updateTable('microvmImage')
            .set({
                status: 'IMAGE-FAILED',
                error: BUILD_NOT_STARTED,
                attemptedLayerHash: null,
                updatedAt: new Date(),
            })
            .where('url', '=', url)
            .where('buildAttemptId', '=', buildAttemptId)
            .execute()
        return false
    }
}

/**
 * Called on every save of a code environment. It starts a build unless one is in progress, also
 * for a url already built: an org can push new content under the same tag, and a save is the
 * admin's way to get it, or to retry a failed build.
 */
export async function requestImageBuild(db: DBExecutor, url: string): Promise<void> {
    if (SIMULATE_CODE_BUILD) {
        await db
            .insertInto('microvmImage')
            .values({
                url,
                status: 'IMAGE-READY',
                imageArn: `arn:aws:lambda:us-east-1:000000000000:microvm-image:simulated-${urlHash(url)}`,
                imageVersion: '1.0',
                layerHash: 'simulated',
                attemptedLayerHash: 'simulated',
            })
            .onConflict((oc) => oc.column('url').doNothing())
            .execute()
        return
    }
    let config: MicrovmConfig | null
    try {
        config = await getMicrovmConfig({ fresh: true })
    } catch (err) {
        // The save has already made the code environment's database and files; the reconcile builds
        // the image on its next pass.
        logger.error('Failed to read the MicroVM IDE settings for an image build', err, { url })
        return
    }
    if (!config) return
    await startImageBuild(db, url, config, { rebuild: true })
}

export function imageNotReadyMessage(status: MicrovmImageStatus | undefined, error?: string | null): string {
    if (error === BUILD_NOT_STARTED) {
        return 'The run environment is not ready. Its build could not start. Try again in a few minutes.'
    }
    if (status === 'IMAGE-FAILED') {
        return 'The run environment is not ready. Its build failed. Contact your organization administrator.'
    }
    return 'The run environment is not ready. It is being built. Try again in a few minutes.'
}

/**
 * The image a study's runner starts from: the one built for its code environment's url.
 * Throws an ActionFailure, whose text the IDE's terminal shows, if none is usable.
 */
export async function requireRunnerImage(
    studyId: string,
    db: DBExecutor,
): Promise<{ imageArn: string; imageVersion: string }> {
    const { url } = await fetchCodeEnvForStudyId(studyId, db)
    const readImage = () =>
        db
            .selectFrom('microvmImage')
            .select(['status', 'error', 'imageArn', 'imageVersion'])
            .where('url', '=', url)
            .executeTakeFirst()
    let image = await readImage()
    // A url with no row was never built: a new environment has none until the reconcile's next pass.
    // One whose build could not start is tried again, unless it has a usable version.
    if (!image || (image.error === BUILD_NOT_STARTED && !image.imageVersion)) {
        const config = await getMicrovmConfig()
        if (config) {
            await startImageBuild(db, url, config)
            image = await readImage()
        }
    }
    // The version, not the status: a rebuild in progress or failed leaves the last good version usable.
    if (!image?.imageArn || !image.imageVersion) {
        throw new ActionFailure(imageNotReadyMessage(image?.status, image?.error))
    }
    return { imageArn: image.imageArn, imageVersion: image.imageVersion }
}
