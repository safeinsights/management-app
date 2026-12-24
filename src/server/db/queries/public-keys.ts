import { throwNotFound } from '@/lib/errors'
import { participatingOrgIdsOf } from '@/server/db/fusion'
import { currentDb } from '@/server/request-context'
import type { PublicKey } from 'si-encryption/job-results/types'

const publicKeysOfOrgs = (orgIds: string[]) =>
    currentDb()
        .selectFrom('orgUser')
        .innerJoin('userPublicKey', 'userPublicKey.userId', 'orgUser.userId')
        .select(['userPublicKey.publicKey', 'userPublicKey.fingerprint'])
        .where('orgUser.orgId', 'in', orgIds)
        // One row per key, for a reviewer who belongs to several of the organizations.
        .distinctOn('userPublicKey.fingerprint')
        .execute()

export const getOrgPublicKeysRaw = (orgId: string) => publicKeysOfOrgs([orgId])

// Who the enclave encrypts a job's logs and results to. The outputs of a fusion study are the
// destination's, and the reviewers of every Data Partner decide on them.
export async function getReviewerPublicKeysForJobRaw(jobId: string) {
    const job = await currentDb()
        .selectFrom('studyJob')
        .innerJoin('study', 'study.id', 'studyJob.studyId')
        .select(['study.orgId', 'studyJob.sourceOrgId'])
        .select((eb) => participatingOrgIdsOf(eb.ref('study.id')).as('participatingOrgIds'))
        .where('studyJob.id', '=', jobId)
        .executeTakeFirstOrThrow(throwNotFound(`job ${jobId}`))
    return publicKeysOfOrgs(job.sourceOrgId ? [job.sourceOrgId] : [job.orgId, ...job.participatingOrgIds])
}

export const getReviewerPublicKeysForJob = async (jobId: string) =>
    toPublicKeys(await getReviewerPublicKeysForJobRaw(jobId))

export const getOrgPublicKeys = async (orgId: string) => toPublicKeys(await getOrgPublicKeysRaw(orgId))

function toPublicKeys(keys: Awaited<ReturnType<typeof getOrgPublicKeysRaw>>): PublicKey[] {
    return keys.map(({ publicKey, fingerprint }) => {
        const arrayBuffer = new ArrayBuffer(publicKey.byteLength)
        new Uint8Array(arrayBuffer).set(publicKey)
        return { publicKey: arrayBuffer, fingerprint }
    })
}

const labOrgIdForJob = async (jobId: string) =>
    await currentDb()
        .selectFrom('studyJob')
        .innerJoin('study', 'study.id', 'studyJob.studyId')
        .select('study.submittedByOrgId')
        .where('studyJob.id', '=', jobId)
        .executeTakeFirstOrThrow(throwNotFound(`job ${jobId}`))

export async function getLabPublicKeysForJob(jobId: string): Promise<PublicKey[]> {
    const { submittedByOrgId } = await labOrgIdForJob(jobId)
    return getOrgPublicKeys(submittedByOrgId)
}

export async function getLabPublicKeysForStudy(studyId: string): Promise<PublicKey[]> {
    const { submittedByOrgId } = await currentDb()
        .selectFrom('study')
        .select('submittedByOrgId')
        .where('id', '=', studyId)
        .executeTakeFirstOrThrow(throwNotFound(`study ${studyId}`))
    return getOrgPublicKeys(submittedByOrgId)
}
