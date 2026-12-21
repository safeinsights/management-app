import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/database'
import { triggerMicrovmImageBuild } from '@/server/aws'
import { getMicrovmConfig, type MicrovmConfig } from './config'
import { insertTestCodeEnv, insertTestStudyOnly } from '@/tests/unit.helpers'
import { claimImageBuild, imageNotReadyMessage, requestImageBuild, requireRunnerImage, urlHash } from './images'

vi.mock(import('@/server/aws'), async (importOriginal) => ({
    ...(await importOriginal()),
    triggerMicrovmImageBuild: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('./config', () => ({ getMicrovmConfig: vi.fn() }))
vi.mock('@/lib/logger', () => ({
    __esModule: true,
    default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock(import('@/server/config'), async (importOriginal) => ({
    ...(await importOriginal()),
    SIMULATE_CODE_BUILD: false,
}))

const config = { layerHash: 'layer-1', layerSourceUri: 's3://assets/layer.zip' } as MicrovmConfig
const newUrl = () => `example.com/r-base:${randomUUID()}`
const rowFor = (url: string) =>
    db.selectFrom('microvmImage').selectAll('microvmImage').where('url', '=', url).executeTakeFirstOrThrow()

beforeEach(() => {
    vi.mocked(triggerMicrovmImageBuild).mockClear()
    vi.mocked(getMicrovmConfig).mockResolvedValue(config)
})

describe('urlHash', () => {
    // iac's build job names the image and the ECR tag with this value, so it is a contract.
    it('is the first 16 hex characters of the SHA-256 of the url', () => {
        expect(urlHash('harbor.safeinsights.org/openstax/r-base:2025-05-15')).toBe('f3c76c4be76a1d88')
    })
})

describe('claimImageBuild', () => {
    it('claims a url that has no row, under a new build attempt', async () => {
        const url = newUrl()
        const buildAttemptId = await claimImageBuild(db, url, 'layer-1')
        expect(await rowFor(url)).toMatchObject({
            status: 'IMAGE-PENDING',
            attemptedLayerHash: 'layer-1',
            buildAttemptId,
        })
    })

    it('gives each claim of a url a new build attempt', async () => {
        const url = newUrl()
        const first = await claimImageBuild(db, url, 'layer-1')
        await db.updateTable('microvmImage').set({ status: 'IMAGE-FAILED' }).where('url', '=', url).execute()
        const second = await claimImageBuild(db, url, 'layer-1', { rebuild: true })
        expect(second).not.toBe(first)
        expect((await rowFor(url))?.buildAttemptId).toBe(second)
    })

    // Two code environments with one url, saved together, must give one build.
    it('refuses a second claim while a build is in progress', async () => {
        const url = newUrl()
        await claimImageBuild(db, url, 'layer-1')
        expect(await claimImageBuild(db, url, 'layer-1')).toBeNull()
        expect(await claimImageBuild(db, url, 'layer-2')).toBeNull()
    })

    it('refuses a url whose image is already built on this layer', async () => {
        const url = newUrl()
        await claimImageBuild(db, url, 'layer-1')
        await db
            .updateTable('microvmImage')
            .set({ status: 'IMAGE-READY', imageVersion: '1.0' })
            .where('url', '=', url)
            .execute()
        expect(await claimImageBuild(db, url, 'layer-1')).toBeNull()
    })

    it('claims a built url when the layer has changed, and keeps the usable version', async () => {
        const url = newUrl()
        await claimImageBuild(db, url, 'layer-1')
        await db
            .updateTable('microvmImage')
            .set({ status: 'IMAGE-READY', imageVersion: '1.0' })
            .where('url', '=', url)
            .execute()
        expect(await claimImageBuild(db, url, 'layer-2')).toEqual(expect.any(String))
        expect(await rowFor(url)).toMatchObject({
            status: 'IMAGE-PENDING',
            attemptedLayerHash: 'layer-2',
            imageVersion: '1.0',
        })
    })

    // The reconcile must not start the same failed build every 15 minutes, but an admin who saves
    // the url again after correcting the image in Harbor must get a new build.
    it('claims a build that failed on this layer only when asked to rebuild', async () => {
        const url = newUrl()
        await claimImageBuild(db, url, 'layer-1')
        await db
            .updateTable('microvmImage')
            .set({ status: 'IMAGE-FAILED', error: 'BASE_IMAGE_UNAVAILABLE' })
            .where('url', '=', url)
            .execute()
        expect(await claimImageBuild(db, url, 'layer-1')).toBeNull()
        expect(await claimImageBuild(db, url, 'layer-1', { rebuild: true })).toEqual(expect.any(String))
        expect(await rowFor(url)).toMatchObject({ status: 'IMAGE-PENDING', error: null })
    })

    // An org can push new content under the same tag, and a save must build from it.
    it('claims a url already built on this layer when asked to rebuild, and keeps the usable version', async () => {
        const url = newUrl()
        await claimImageBuild(db, url, 'layer-1')
        await db
            .updateTable('microvmImage')
            .set({ status: 'IMAGE-READY', imageVersion: '1.0' })
            .where('url', '=', url)
            .execute()
        expect(await claimImageBuild(db, url, 'layer-1', { rebuild: true })).toEqual(expect.any(String))
        expect(await rowFor(url)).toMatchObject({ status: 'IMAGE-PENDING', imageVersion: '1.0' })
    })

    it('refuses a rebuild while a build is in progress', async () => {
        const url = newUrl()
        await claimImageBuild(db, url, 'layer-1')
        expect(await claimImageBuild(db, url, 'layer-1', { rebuild: true })).toBeNull()
        await db.updateTable('microvmImage').set({ status: 'IMAGE-RUNNING' }).where('url', '=', url).execute()
        expect(await claimImageBuild(db, url, 'layer-1', { rebuild: true })).toBeNull()
    })
})

describe('requestImageBuild', () => {
    // The tag can name new content in the registry, so every save builds again.
    it('starts a new build when the url is already built on the current layer', async () => {
        const url = newUrl()
        await requestImageBuild(db, url)
        await db
            .updateTable('microvmImage')
            .set({ status: 'IMAGE-READY', imageVersion: '1.0', layerHash: 'layer-1' })
            .where('url', '=', url)
            .execute()
        await requestImageBuild(db, url)
        expect(triggerMicrovmImageBuild).toHaveBeenCalledTimes(2)
        expect(await rowFor(url)).toMatchObject({ status: 'IMAGE-PENDING', imageVersion: '1.0' })
    })

    it('retries a build that failed on the current layer', async () => {
        const url = newUrl()
        await requestImageBuild(db, url)
        await db
            .updateTable('microvmImage')
            .set({ status: 'IMAGE-FAILED', error: 'BUILD_ERROR' })
            .where('url', '=', url)
            .execute()
        await requestImageBuild(db, url)
        expect(triggerMicrovmImageBuild).toHaveBeenCalledTimes(2)
    })

    // Two saves together, or two code environments with one url, must give one build.
    it('starts one build for a new url, with the hash and the current layer', async () => {
        const url = newUrl()
        await requestImageBuild(db, url)
        await requestImageBuild(db, url)
        expect(triggerMicrovmImageBuild).toHaveBeenCalledTimes(1)
        expect(triggerMicrovmImageBuild).toHaveBeenCalledWith({
            url,
            buildAttemptId: (await rowFor(url))?.buildAttemptId,
            urlHash: urlHash(url),
            layerHash: 'layer-1',
            layerSourceUri: 's3://assets/layer.zip',
        })
    })

    it('does nothing where the IDE is not on MicroVMs', async () => {
        vi.mocked(getMicrovmConfig).mockResolvedValue(null)
        const url = newUrl()
        await requestImageBuild(db, url)
        expect(triggerMicrovmImageBuild).not.toHaveBeenCalled()
        expect(
            await db.selectFrom('microvmImage').select('id').where('url', '=', url).executeTakeFirst(),
        ).toBeUndefined()
    })

    // The save has already made the code environment's database and files by now.
    it('does not fail the save when the IDE settings cannot be read', async () => {
        vi.mocked(getMicrovmConfig).mockRejectedValue(new Error('ssm unavailable'))
        await expect(requestImageBuild(db, newUrl())).resolves.toBeUndefined()
        expect(triggerMicrovmImageBuild).not.toHaveBeenCalled()
    })

    // A warm instance may hold the settings from before a deploy changed the IDE layer.
    it('reads the IDE settings fresh', async () => {
        await requestImageBuild(db, newUrl())
        expect(getMicrovmConfig).toHaveBeenCalledWith({ fresh: true })
    })

    // A build that never started has no job to report its failure, and the reconcile must try again.
    it('marks the row failed and open to a retry when the build cannot be started', async () => {
        vi.mocked(triggerMicrovmImageBuild).mockRejectedValueOnce(new Error('throttled'))
        const url = newUrl()
        await requestImageBuild(db, url)
        expect(await rowFor(url)).toMatchObject({
            status: 'IMAGE-FAILED',
            error: 'BUILD_NOT_STARTED',
            attemptedLayerHash: null,
        })
    })
})

describe('requireRunnerImage', () => {
    // insertTestStudyOnly makes an R study with no frozen code environment, so the study takes the
    // org's newest non-testing R environment.
    const studyWithUrl = async () => {
        const { org, study } = await insertTestStudyOnly()
        const url = newUrl()
        await insertTestCodeEnv({ orgId: org.id, language: 'R', url })
        return { study, url }
    }

    it('gives the image and version built for the study url', async () => {
        const { study, url } = await studyWithUrl()
        await db
            .insertInto('microvmImage')
            .values({ url, status: 'IMAGE-READY', imageArn: 'arn:image', imageVersion: '2.0' })
            .execute()
        expect(await requireRunnerImage(study.id, db)).toEqual({ imageArn: 'arn:image', imageVersion: '2.0' })
    })

    it('gives no runner while the first build is in progress', async () => {
        const { study, url } = await studyWithUrl()
        await db.insertInto('microvmImage').values({ url, status: 'IMAGE-RUNNING' }).execute()
        await expect(requireRunnerImage(study.id, db)).rejects.toThrow(imageNotReadyMessage('IMAGE-RUNNING'))
    })

    // A new environment has no images until the reconcile runs, up to 15 minutes later. The first
    // researcher to ask must not wait for it, and must not be told a build runs when none does.
    it('starts the first build of a url that has none, and gives no runner yet', async () => {
        const { study, url } = await studyWithUrl()
        await expect(requireRunnerImage(study.id, db)).rejects.toThrow(imageNotReadyMessage(undefined))
        expect(triggerMicrovmImageBuild).toHaveBeenCalledTimes(1)
        expect(triggerMicrovmImageBuild).toHaveBeenCalledWith(expect.objectContaining({ url, layerHash: 'layer-1' }))
        expect(await rowFor(url)).toMatchObject({ status: 'IMAGE-PENDING' })

        await expect(requireRunnerImage(study.id, db)).rejects.toThrow(imageNotReadyMessage('IMAGE-PENDING'))
        expect(triggerMicrovmImageBuild).toHaveBeenCalledTimes(1)
    })

    it('starts no build of a url whose build ran and failed', async () => {
        const { study, url } = await studyWithUrl()
        await db.insertInto('microvmImage').values({ url, status: 'IMAGE-FAILED', error: 'BUILD_ERROR' }).execute()
        await expect(requireRunnerImage(study.id, db)).rejects.toThrow(/administrator/)
        expect(triggerMicrovmImageBuild).not.toHaveBeenCalled()
    })

    // For example when AWS throttles the start. No build runs, so the researcher must not be told
    // that one does, nor to ask an administrator about a build that never ran.
    it('says so when the first build could not start, and tries again on the next request', async () => {
        const { study, url } = await studyWithUrl()
        vi.mocked(triggerMicrovmImageBuild).mockRejectedValueOnce(new Error('ThrottlingException'))
        const notStarted = imageNotReadyMessage('IMAGE-FAILED', 'BUILD_NOT_STARTED')
        expect(notStarted).toMatch(/could not start/)
        await expect(requireRunnerImage(study.id, db)).rejects.toThrow(notStarted)

        await expect(requireRunnerImage(study.id, db)).rejects.toThrow(imageNotReadyMessage('IMAGE-PENDING'))
        expect(triggerMicrovmImageBuild).toHaveBeenCalledTimes(2)
        expect(await rowFor(url)).toMatchObject({ status: 'IMAGE-PENDING' })
    })

    // A rebuild that could not start leaves the last good version, which the runner keeps using.
    it('starts no build when a usable version exists', async () => {
        const { study, url } = await studyWithUrl()
        await db
            .insertInto('microvmImage')
            .values({
                url,
                status: 'IMAGE-FAILED',
                error: 'BUILD_NOT_STARTED',
                imageArn: 'arn:image',
                imageVersion: '1.0',
            })
            .execute()
        expect(await requireRunnerImage(study.id, db)).toEqual({ imageArn: 'arn:image', imageVersion: '1.0' })
        expect(triggerMicrovmImageBuild).not.toHaveBeenCalled()
    })

    it('tells the researcher who can help when the only build failed', async () => {
        const { study, url } = await studyWithUrl()
        await db.insertInto('microvmImage').values({ url, status: 'IMAGE-FAILED', error: 'BUILD_ERROR' }).execute()
        await expect(requireRunnerImage(study.id, db)).rejects.toThrow(/administrator/)
    })

    // A rebuild for a new IDE layer that fails, or that is still in progress, must not stop work.
    it('uses the last good version when a rebuild failed or is in progress', async () => {
        const { study, url } = await studyWithUrl()
        await db
            .insertInto('microvmImage')
            .values({ url, status: 'IMAGE-FAILED', error: 'BUILD_ERROR', imageArn: 'arn:image', imageVersion: '3.0' })
            .execute()
        expect(await requireRunnerImage(study.id, db)).toEqual({ imageArn: 'arn:image', imageVersion: '3.0' })

        await db.updateTable('microvmImage').set({ status: 'IMAGE-PENDING' }).where('url', '=', url).execute()
        expect(await requireRunnerImage(study.id, db)).toEqual({ imageArn: 'arn:image', imageVersion: '3.0' })
    })
})
