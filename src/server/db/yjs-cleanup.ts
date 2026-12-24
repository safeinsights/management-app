import type { Kysely } from 'kysely'

import type { DB } from '@/database/types'
import type { DBExecutor } from '@/database'
import { codeReviewFeedbackDocName } from '@/lib/collaboration-documents'

export async function purgeProposalYjsDocsBeforeAt(
    db: Kysely<DB>,
    { studyId, beforeAt }: { studyId: string; beforeAt: Date },
): Promise<void> {
    await db
        .deleteFrom('yjsDocument')
        .where('studyId', '=', studyId)
        .where('name', 'like', `proposal-${studyId}-%`)
        .where('updatedAt', '<=', beforeAt)
        .execute()
}

// The updatedAt <= beforeAt bound leaves a post-submit write intact, in case it is legitimate
// round-N+1 activity.
export async function purgeReviewFeedbackYjsDocBeforeAt(
    db: DBExecutor,
    { docName, beforeAt }: { studyId: string; docName: string; beforeAt: Date },
): Promise<void> {
    await db.deleteFrom('yjsDocument').where('name', '=', docName).where('updatedAt', '<=', beforeAt).execute()
}

// Code-review doc names are job-keyed and never reused, so no updatedAt bound is needed.
export async function purgeCodeReviewFeedbackYjsDoc(db: DBExecutor, { jobId }: { jobId: string }): Promise<void> {
    await db.deleteFrom('yjsDocument').where('name', '=', codeReviewFeedbackDocName(jobId)).execute()
}
