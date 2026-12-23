import type { StudyReviewCommentKind } from '@/database/types'
import { lexicalJson } from '@/lib/lexical'
import {
    db,
    describe,
    expect,
    insertTestCodeResubmissionNote,
    insertTestOrg,
    insertTestStudyJobData,
    insertTestStudyOnly,
    insertTestSubmittedCode,
    insertTestUser,
    it,
} from '@/tests/unit.helpers'
import launchConfigExample from './contract/launch-config.json'
import { studyPanel } from './study-panel'

type DecisionOptions = {
    studyId: string
    studyJobId: string
    reviewKind: StudyReviewCommentKind
    text: string
    round?: number
    createdAt?: Date
}

// The Data Partner and the lab are different orgs, so a swapped join or slug shows.
async function setup() {
    const partner = await insertTestOrg({ slug: 'partner-org', type: 'enclave' })
    const lab = await insertTestOrg({ slug: 'lab-org', type: 'lab' })
    const { user: researcher } = await insertTestUser({ org: lab })
    const { user: reviewer } = await insertTestUser({ org: partner })
    const decide = ({ text, round = 1, ...row }: DecisionOptions) =>
        db
            .insertInto('studyReviewComment')
            .values({
                ...row,
                authorId: reviewer.id,
                entryType: 'DECISION',
                decision: 'NEEDS-CLARIFICATION',
                body: JSON.parse(lexicalJson(text)),
                round,
            })
            .execute()
    return { partner, lab, researcher, reviewer, decide }
}

describe('studyPanel', () => {
    it('links a first round of code to the page that submits it, with no feedback', async () => {
        const { partner, lab, researcher } = await setup()
        const { study } = await insertTestStudyOnly({
            org: partner,
            submittedByOrg: lab,
            researcherId: researcher.id,
            title: 'Assignment pacing',
        })

        expect(await studyPanel(study.id, db)).toEqual({
            title: 'Assignment pacing',
            facts: [
                { label: 'Data Partner', value: partner.name },
                { label: 'Programming language', value: 'R' },
            ],
            studyPath: `/lab-org/study/${study.id}/view`,
            submitPath: `/lab-org/study/${study.id}/code`,
        })
    })

    // Launched from Explore example data: there is no code to submit yet.
    it('takes a draft back to a page that outlives the draft, and offers no submit', async () => {
        const { partner, lab, researcher } = await setup()
        const { study } = await insertTestStudyOnly({
            org: partner,
            submittedByOrg: lab,
            researcherId: researcher.id,
            status: 'DRAFT',
        })

        const panel = await studyPanel(study.id, db)
        expect(panel.studyPath).toBe(`/lab-org/study/${study.id}/edit`)
        expect(panel.submitPath).toBeUndefined()
    })

    it('gives the review that asked for changes, and links to the page that resubmits', async () => {
        const { lab, researcher, reviewer, decide } = await setup()
        const { study, job } = await insertTestSubmittedCode({
            lab,
            researcherId: researcher.id,
            changesRequested: true,
        })
        await decide({ studyId: study.id, studyJobId: job.id, reviewKind: 'CODE', text: 'Report by week.' })
        // The lab's own note is newer, and is not feedback.
        await insertTestCodeResubmissionNote({
            studyId: study.id,
            studyJobId: job.id,
            authorId: researcher.id,
            round: 1,
        })

        const panel = await studyPanel(study.id, db)
        expect(panel.feedback).toEqual({
            title: 'Reviewer feedback',
            by: reviewer.fullName,
            text: 'Report by week.',
        })
        expect(panel.submitPath).toBe(`/lab-org/study/${study.id}/resubmit`)
    })

    it('gives the outputs review when that one opened the round, not the older code review', async () => {
        const { partner, lab, researcher, decide } = await setup()
        const { study, job } = await insertTestStudyJobData({
            org: partner,
            submittedByOrg: lab,
            researcherId: researcher.id,
            jobStatus: 'FILES-REJECTED',
        })
        await decide({ studyId: study.id, studyJobId: job.id, reviewKind: 'RESULTS', text: 'Drop the names.' })
        await decide({ studyId: study.id, studyJobId: job.id, reviewKind: 'CODE', text: 'Report by week.' })

        const panel = await studyPanel(study.id, db)
        expect(panel.feedback?.text).toBe('Drop the names.')
        expect(panel.submitPath).toBe(`/lab-org/study/${study.id}/resubmit`)
    })

    it('gives the newest of two reviews of the same code', async () => {
        const { lab, researcher, decide } = await setup()
        const { study, job } = await insertTestSubmittedCode({
            lab,
            researcherId: researcher.id,
            changesRequested: true,
        })
        const review = { studyId: study.id, studyJobId: job.id, reviewKind: 'CODE' as const }
        await decide({ ...review, text: 'Second.', round: 2, createdAt: new Date('2026-12-02') })
        await decide({ ...review, text: 'First.', round: 1, createdAt: new Date('2026-12-01') })

        expect((await studyPanel(study.id, db)).feedback?.text).toBe('Second.')
    })

    // The app's own pages show nothing for such a run (latestRunFeedback).
    it('does not give the feedback of an older run for a decision that came without one', async () => {
        const { partner, lab, researcher, reviewer } = await setup()
        const { study } = await insertTestStudyJobData({
            org: partner,
            submittedByOrg: lab,
            researcherId: researcher.id,
            jobStatus: 'FILES-REJECTED',
            priorRuns: [
                {
                    ranAt: new Date('2026-12-01'),
                    decision: 'FILES-REJECTED',
                    feedback: { authorId: reviewer.id, text: 'About the first run.' },
                },
            ],
        })

        expect((await studyPanel(study.id, db)).feedback).toBeUndefined()
    })

    it('leaves the feedback out when the decision came without one', async () => {
        const { lab, researcher } = await setup()
        const { study } = await insertTestSubmittedCode({ lab, researcherId: researcher.id, changesRequested: true })

        expect((await studyPanel(study.id, db)).feedback).toBeUndefined()
    })

    // The IDE is tested against this example in iac, so a field it does not know must fail here.
    it('has the fields of the si-hooks contract example', async () => {
        const { lab, researcher, decide } = await setup()
        const { study, job } = await insertTestSubmittedCode({
            lab,
            researcherId: researcher.id,
            changesRequested: true,
        })
        await decide({ studyId: study.id, studyJobId: job.id, reviewKind: 'CODE', text: 'Report by week.' })

        const { panel: example } = launchConfigExample
        const panel = await studyPanel(study.id, db)
        expect(Object.keys(panel).sort()).toEqual(Object.keys(example).sort())
        expect(Object.keys(panel.facts[0]).sort()).toEqual(Object.keys(example.facts[0]).sort())
        expect(Object.keys(panel.feedback!).sort()).toEqual(Object.keys(example.feedback).sort())
    })
})
