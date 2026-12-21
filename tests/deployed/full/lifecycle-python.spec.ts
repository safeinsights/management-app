import { Routes } from '@/lib/routes/definitions'
import { onStudyPage } from '../../flows/page'
import path from 'path'
import { fillAndSubmitProposal, fillStep1, confirmStep1 } from '../../flows/proposal.flows'
import { electMainFile, submitCodeForReview, uploadAndExpectFiles } from '../../flows/code.flows'
import { approveOpenCodeReview, openCodeReviewEditor, reviewerApprovesProposal } from '../../flows/review.flows'
import { CONTAINERIZER_TIMEOUT, STAGE_TEST_TIMEOUT } from '../config'
import { expect, forgetStudy, rememberStudy, test } from '../fixtures'
import {
    CODE_READY_PILL,
    CODE_SAMPLES,
    SCAN_ANY_VERDICT,
    acknowledgeStudyAgreementIfShown,
    dataPartnerName,
    labSlug,
    orgs,
    openCodePage,
    waitForAiSummary,
    waitForReviewerPill,
    waitForScanVerdict,
} from '../lifecycle'

// The Python code environment through the scanner, the AI review and the containerizer. It stops
// once the image is queued: there is no known-good Python script for the enclave's data access yet,
// so a run would only prove an error path.

test.describe.configure({ mode: 'serial' })

const state = { studyId: '', title: '' }

test('the researcher proposes a Python study', async ({ roleContext, target }) => {
    state.title = `E2E lifecycle Python ${target.name} ${Date.now().toString(36)}`
    const { page } = await roleContext('researcher')
    await page.goto(Routes.studyRequest({ orgSlug: labSlug() }), { waitUntil: 'domcontentloaded' })
    await fillStep1(page, state.title, dataPartnerName(), 'Python')
    await confirmStep1(page)
    await page.waitForURL(onStudyPage(labSlug(), Routes.studyProposal))
    state.studyId = page.url().match(/\/study\/([^/]+)/)![1]
    rememberStudy(state.studyId)
    await fillAndSubmitProposal(page)
})

test('the reviewer approves the proposal', async ({ roleContext }) => {
    const { page } = await roleContext('reviewer')
    await reviewerApprovesProposal(page, orgs(), state.title)
})

test('the researcher uploads and submits Python code', async ({ roleContext }) => {
    const { page } = await roleContext('researcher')
    await openCodePage(page, state.studyId)
    await uploadAndExpectFiles(page, [path.join(CODE_SAMPLES, 'analysis.py')])
    await electMainFile(page, 'analysis.py')
    await submitCodeForReview(page)
})

test('the scanner and the AI review handle Python', async ({ roleContext }) => {
    test.setTimeout(STAGE_TEST_TIMEOUT * 3)
    const { page } = await roleContext('reviewer')
    await waitForScanVerdict(page, state.studyId, SCAN_ANY_VERDICT)
    await waitForAiSummary(page, state.studyId)
})

test('the containerizer readies the Python image', async ({ roleContext }) => {
    test.setTimeout(STAGE_TEST_TIMEOUT + CONTAINERIZER_TIMEOUT)
    const { page } = await roleContext('reviewer')
    await openCodeReviewEditor(page, orgs(), state.title)
    await acknowledgeStudyAgreementIfShown(page)
    await approveOpenCodeReview(page, orgs())
    await waitForReviewerPill(page, state.title, CODE_READY_PILL, CONTAINERIZER_TIMEOUT)
})

test('the Python study is deleted', async ({ qaApi }) => {
    const response = await qaApi.deleteStudy(state.studyId)
    expect([200, 404], await response.text()).toContain(response.status())
    forgetStudy(state.studyId)
})
