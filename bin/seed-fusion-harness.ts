/* eslint-disable no-console */
/**
 * Puts one fusion study, ready to launch, into a throwaway database, for the two-tunnel harness in
 * the fusion-testing repo (dp-to-dp/bin/mgmt-app.sh). Prints the ids that harness needs as NAME=value.
 *
 * The orgs keep fixed slugs and take the public keys they are given, so the harness can sign as
 * them. Every call adds a new study, because a leg runs once.
 *
 * Needs ALLOW_TESTING_DATA=TRUE, SOURCE_PUBLIC_KEY_PEM and DESTINATION_PUBLIC_KEY_PEM.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { db } from '@/database'
import { openStudyJob } from '@/database/job-status-writer'
import { insertFusionParticipants } from '@/server/db/fusion'
import { seedStudyFor } from '../tests/e2e.seed'
import { testingDataAllowed } from './lib/testing-data-gate'

const LAB_SLUG = 'fusion-harness-lab'

const required = (name: string) => {
    const value = process.env[name]
    if (!value) throw new Error(`${name} is required`)
    return value
}

const upsertOrg = async (slug: string, org: { type: 'enclave'; publicKey: string } | { type: 'lab' }) => {
    const settings =
        org.type === 'enclave' ? { publicKey: org.publicKey, fusionEnabled: true } : { fusionEnabled: true }
    return db
        .insertInto('org')
        .values({ slug, name: `Fusion harness ${slug}`, email: `${slug}@example.com`, type: org.type, settings })
        .onConflict((oc) => oc.column('slug').doUpdateSet({ settings }))
        .returning(['id', 'slug'])
        .executeTakeFirstOrThrow()
}

const main = async () => {
    if (!testingDataAllowed('seed-fusion-harness')) return

    await upsertOrg(LAB_SLUG, { type: 'lab' })
    const source = await upsertOrg(process.env.SOURCE_ORG || 'dp-a', {
        type: 'enclave',
        publicKey: required('SOURCE_PUBLIC_KEY_PEM'),
    })
    const destination = await upsertOrg(process.env.DESTINATION_ORG || 'dp-b', {
        type: 'enclave',
        publicKey: required('DESTINATION_PUBLIC_KEY_PEM'),
    })

    const { studyId } = await seedStudyFor({
        title: `Fusion harness ${randomUUID()}`,
        status: 'APPROVED',
        enclaveSlug: destination.slug,
        labSlug: LAB_SLUG,
    })
    await db.updateTable('study').set({ isFusion: true }).where('id', '=', studyId).execute()
    await insertFusionParticipants(db, { studyId, destinationOrgId: destination.id, sourceOrgIds: [source.id] })
    const leg = await db.selectFrom('fusionLeg').select('id').where('studyId', '=', studyId).executeTakeFirstOrThrow()

    const destinationJob = await openStudyJob(db, studyId, { actor: 'qa' })
    const sourceJob = await openStudyJob(db, studyId, { actor: 'qa', sourceOrgId: source.id })
    await db
        .insertInto('fusionLegRun')
        .values({
            legId: leg.id,
            attempt: 1,
            status: 'READY',
            sourceJobId: sourceJob.id,
            destinationJobId: destinationJob.id,
            relaySessionId: `rs-${randomUUID()}`,
            sessionNonce: randomBytes(32).toString('base64url'),
        })
        .execute()

    console.log(`STUDY_ID=${studyId}`)
    console.log(`LEG_ID=${leg.id}`)
    console.log(`SRC_JOB_ID=${sourceJob.id}`)
    console.log(`DST_JOB_ID=${destinationJob.id}`)
}

main()
    .catch((error) => {
        console.error(error)
        process.exitCode = 1
    })
    .finally(() => db.destroy())
