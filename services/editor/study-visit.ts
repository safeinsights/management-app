// A save moves the study's Last updated, so everyone in the document when it saves has seen it: the
// last editor, who may already have left, and whoever is still connected. Otherwise an edit stored
// just after its author leaves would mark the study unread for that author (OTTER-838).

import type { DbQuery, ParsedDocumentName } from './auth.ts'

export type StudySide = 'researcher' | 'reviewer'

type MaybeUserContext = { user?: { id?: unknown } } | null | undefined

export function editorUserIds(contexts: unknown[]): string[] {
    const ids = contexts
        .map((context) => (context as MaybeUserContext)?.user?.id)
        .filter((id): id is string => typeof id === 'string')
    return [...new Set(ids)]
}

// The side that edits the document: the Data Partner writes the feedback documents, the lab writes
// the proposal and its code. A save stamps only that side, so a dual-role editor's other side keeps
// its dot (OTTER-1078).
export function audienceForDocument(parsed: ParsedDocumentName): StudySide | null {
    switch (parsed.kind) {
        case 'review-feedback':
        case 'code-review-feedback':
        case 'outputs-review-feedback':
            return 'reviewer'
        case 'proposal-fields':
        case 'proposal-text':
        case 'proposal-resubmission-note':
        case 'code-resubmission-note':
        case 'code-submission':
            return 'researcher'
        case 'study-events':
            return null
    }
}

// Same rule as the app's markStudyOpened: stamped for the org of `audience`, and never moves back.
export async function markStudyOpenedByEditors(
    studyId: string,
    userIds: string[],
    audience: StudySide,
    db: Pick<DbQuery, 'query'>,
): Promise<void> {
    if (userIds.length === 0) return

    await db.query(
        `INSERT INTO study_last_opened (study_id, user_id, org_id, opened_at)
         SELECT study.id, user_id,
                CASE WHEN $3::text = 'reviewer' THEN study.org_id ELSE study.submitted_by_org_id END,
                clock_timestamp()
         FROM study, unnest($2::uuid[]) AS user_id
         WHERE study.id = $1::uuid
         ON CONFLICT (user_id, study_id, org_id)
         DO UPDATE SET opened_at = greatest(study_last_opened.opened_at, excluded.opened_at)`,
        [studyId, userIds, audience],
    )
}
