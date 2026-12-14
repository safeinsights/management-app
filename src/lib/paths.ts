import type { LegalDocumentType } from '@/database/types'
import type { MinimalCodeEnvInfo, MinimalJobInfo, MinimalStudyInfo, StudyDocumentType } from '@/lib/types'
import { sanitizeFileName } from './utils'

export const pathForStudy = (parts: MinimalStudyInfo) => `studies/${parts.orgSlug}/${parts.studyId}`

export const pathForStudyJob = (parts: MinimalJobInfo) => `${pathForStudy(parts)}/jobs/${parts.studyJobId}`

export const pathForStudyJobCode = (parts: MinimalJobInfo) => `${pathForStudyJob(parts)}/code`

export const pathForStudyJobCodeFile = (parts: MinimalJobInfo, fileName: string) =>
    `${pathForStudyJobCode(parts)}/${sanitizeFileName(fileName)}`

export const pathForStudyDocuments = (parts: MinimalStudyInfo, docType: StudyDocumentType) =>
    `${pathForStudy(parts)}/docs/${docType}`

export const pathForStudyDocumentFile = (parts: MinimalStudyInfo, docType: StudyDocumentType, fileName: string) =>
    `${pathForStudyDocuments(parts, docType)}/${sanitizeFileName(fileName)}`

// The versionId is the whole key: drafts have no version number yet, and one object per version
// stops a replacement draft colliding with a published file.
export const pathForLegalDocumentVersion = (parts: {
    type: LegalDocumentType
    legalDocumentId: string
    versionId: string
}) => `legal/${parts.type}/${parts.legalDocumentId}/${parts.versionId}`

const pathForCodeEnv = (parts: MinimalCodeEnvInfo) => `code-env/${parts.orgSlug}/${parts.codeEnvId}`

export const pathForStarterCodePrefix = (parts: MinimalCodeEnvInfo) => `${pathForCodeEnv(parts)}/starter-code`

export const pathForStarterCode = (parts: MinimalCodeEnvInfo & { fileName: string }) =>
    `${pathForStarterCodePrefix(parts)}/${parts.fileName}`

export const pathForSampleData = (parts: MinimalCodeEnvInfo & { sampleDataPath?: string | null }) => {
    const base = `${pathForCodeEnv(parts)}/sample-data`
    return parts.sampleDataPath ? `${base}/${parts.sampleDataPath}` : base
}

export const pathForJobScanArtifacts = (parts: { studyJobId: string }) => `scan-artifacts/jobs/${parts.studyJobId}`

export const pathForCodeEnvScanArtifacts = (parts: { codeEnvId: string }) =>
    `scan-artifacts/code-env/${parts.codeEnvId}`

// Everything under here answers with an attachment rather than a document, which callers that
// navigate (rather than link) have to know about: the browser keeps the current page mounted.
export const DOWNLOAD_PREFIX = '/dl/'

export const studyDocumentURL = (studyId: string, type: StudyDocumentType, fileName: string) =>
    `${DOWNLOAD_PREFIX}study-documents/${studyId}/${type}/${fileName}`

export const studyCodeURL = (jobId: string, fileName: string) => `${DOWNLOAD_PREFIX}study-code/${jobId}/${fileName}`

// The version id alone: the route presigns on request, so a table can list a hundred agreements
// without minting a hundred signatures that expire in an hour.
export const legalDocumentDownloadURL = (versionId: string) => `${DOWNLOAD_PREFIX}legal/${versionId}`

// Stored objects carry an opaque S3 key, so the name the reviewer sees — in the download's
// Content-Disposition and as the in-app viewer's title — is supplied here rather than by storage.
export const SCAN_LOG_FILE_NAME = 'security-scan-log.txt'

// '404' is Routes.notFound: without it the proxy's org-membership guard reads `/404` as an org
// slug and redirects the not-found page to the dashboard for everyone but SI admins. 'ide' is the
// MicroVM IDE launch route (src/app/ide), whose actions check study access themselves.
const NON_ORG_PREFIXES = [
    'about',
    'account',
    'dl',
    'editor-demo',
    'dashboard',
    'researcher',
    'user-key',
    'legal',
    'terms-of-service',
    'privacy-notice',
    'support',
    'admin',
    '404',
    'ide',
]
export function extractOrgSlugFromPath(pathname: string) {
    const parts = pathname.split('/').slice(1)
    if (NON_ORG_PREFIXES.includes(parts[0])) {
        return null
    }

    return parts[0] || null
}

export function basename(path: string) {
    const parts = path.split('/')
    return parts[parts.length - 1]
}

export function bareExtension(fileName: string): string {
    return fileName.split('.').pop()?.toLowerCase() ?? ''
}
