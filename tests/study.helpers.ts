import type { APIRequestContext, Page } from '@playwright/test'
import { createEnclaveClient } from './api/enclave-client'
import { expect } from './e2e.helpers'
import { ENCLAVE_SLUG, LAB_SLUG } from './e2e.seed'
import * as flows from './flows'

// The page flows themselves live in tests/flows, which the deployed tier shares; this adds what only
// the hermetic tier can use. A name declared here replaces the flow of the same name.
export * from './flows'

export const SEEDED_ORGS: flows.StudyOrgs = { labSlug: LAB_SLUG, enclaveSlug: ENCLAVE_SLUG }
export const RESEARCHER_DASHBOARD = flows.researcherDashboard(SEEDED_ORGS)
export const REVIEWER_DASHBOARD = flows.reviewerDashboard(SEEDED_ORGS)

// Hermetic specs always run against the seeded orgs, so they call these flows without naming them.
const withSeededOrgs =
    <A extends unknown[], R>(flow: (page: Page, orgs: flows.StudyOrgs, ...args: A) => R) =>
    (page: Page, ...args: A) =>
        flow(page, SEEDED_ORGS, ...args)

export const navigateToProposeStudy = withSeededOrgs(flows.navigateToProposeStudy)
export const navigateToCodeUpload = withSeededOrgs(flows.navigateToCodeUpload)
export const researcherResubmitsCode = withSeededOrgs(flows.researcherResubmitsCode)
export const reviewerApprovesProposal = withSeededOrgs(flows.reviewerApprovesProposal)
export const openCodeReviewEditor = withSeededOrgs(flows.openCodeReviewEditor)
export const reviewerApprovesCode = withSeededOrgs(flows.reviewerApprovesCode)
export const reviewerOpensAvailableOutputs = withSeededOrgs(flows.reviewerOpensAvailableOutputs)
export const reviewerDecryptsAvailableOutputs = withSeededOrgs(flows.reviewerDecryptsAvailableOutputs)
export const reviewerDecryptsErrorLogs = withSeededOrgs(flows.reviewerDecryptsErrorLogs)
export const verifyErroredOutputsSharedDisplay = withSeededOrgs(flows.verifyErroredOutputsSharedDisplay)
export const verifyOutputsSharedDisplay = withSeededOrgs(flows.verifyOutputsSharedDisplay)
export const verifyOutputsViewedBadge = withSeededOrgs(flows.verifyOutputsViewedBadge)

export const openStudy = (page: Page, studyTitle: string, dashboard = RESEARCHER_DASHBOARD) =>
    flows.openStudy(page, dashboard, studyTitle)

// The enclave's upload, played in-process: encrypted with the test key every seeded user holds and
// POSTed to /api/job/:id/results, which records RUN-COMPLETE (a result) or JOB-ERRORED (a log only).
export async function uploadResults(request: APIRequestContext, jobId: string) {
    const response = await createEnclaveClient(request).uploadResults(jobId, {
        resultFile: 'tests/assets/results-with-pii.csv',
    })
    expect(response.status(), await response.text()).toBe(200)
}

export async function uploadErrorLogs(request: APIRequestContext, jobId: string) {
    const response = await createEnclaveClient(request).uploadResults(jobId, { logFile: 'tests/assets/error-log.txt' })
    expect(response.status(), await response.text()).toBe(200)
}
