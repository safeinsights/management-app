import * as path from 'node:path'
import { sanitizeFileName } from '@/lib/utils'
import { getConfigValue } from '@/server/config'

// Written for the IDE's AI assistant by context-writer.ts; never part of the study's code.
export const AGENT_CONTEXT_FILE_NAME = 'CLAUDE.md'

export const isStudyCodeFileName = (name: string) => !name.startsWith('.') && name !== AGENT_CONTEXT_FILE_NAME

export async function getStudyFilesPath(studyId: string): Promise<string> {
    return path.join(await getConfigValue('CODER_FILES'), studyId)
}

// Inside the study's workspace, so the researcher can also write a source organization's code in the
// IDE. A folder, which the study's own file list skips, so the two sides never mix.
export const FUSION_SOURCES_DIR = 'fusion'

export async function getFusionSourceFilesPath(studyId: string, orgSlug: string): Promise<string> {
    return path.join(await getStudyFilesPath(studyId), FUSION_SOURCES_DIR, sanitizeFileName(orgSlug))
}
