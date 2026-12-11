import * as path from 'node:path'
import { getConfigValue } from '@/server/config'

// Written for the IDE's AI assistant by context-writer.ts; never part of the study's code.
export const AGENT_CONTEXT_FILE_NAME = 'CLAUDE.md'

export const isStudyCodeFileName = (name: string) => !name.startsWith('.') && name !== AGENT_CONTEXT_FILE_NAME

export async function getStudyFilesPath(studyId: string): Promise<string> {
    return path.join(await getConfigValue('CODER_FILES'), studyId)
}
