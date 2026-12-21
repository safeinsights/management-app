import type { ScreenRuleEntry } from './screen-rules'
import { awaitingFilesDecisionOnError, isOutputsReviewElsewhere } from './state'

// Order = display precedence, first match wins. The live contract is the reviewer table in
// docs/study-screens-logic.md — extend from there.
export const REVIEWER_SCREEN_RULES = [
    // First: a fusion study's outputs, errored or not, while it is another Data Partner's turn.
    ['reviewer-outputs-waiting', { when: isOutputsReviewElsewhere }],

    ['reviewer-outputs-errored', { when: (s) => awaitingFilesDecisionOnError(s) }],

    // Keyed on resultsDisplayStatus so routing reads the same fact the screen's own guard checks.
    ['reviewer-outputs-available', { when: (s) => s.resultsDisplayStatus === 'RUN-COMPLETE' }],

    // Only decided results reach here. Out-ranks the code decision, since CODE-APPROVED is always
    // present once results land.
    ['reviewer-outputs-decided', { when: (s) => s.hasResults }],

    // Code approved: the outputs step ("preparing code") from the moment of approval, not only once the
    // enclave reports a stage (OTTER-673, spec: "Code approved" always has a Next step). The approved
    // code screen itself is reached only by walking back (/review/code, resolveReviewerCodeScreen).
    ['reviewer-outputs-pending', { when: (s) => s.codeDecision === 'CODE-APPROVED' }],

    ['reviewer-code-feedback', { when: (s) => s.codeDecision !== null }],

    // OTTER-727 removed the `reviewer-agreements` gate above this rule, leaving that screen
    // retained but unreachable; it is superseded by SLA acknowledgements (SHRMP-273).
    ['reviewer-code-review', { when: (s) => s.codeAwaitingDecision }],

    [
        'reviewer-proposal-feedback',
        {
            when: (s) =>
                !s.hasSubmittedCode &&
                (s.status === 'APPROVED' || s.status === 'REJECTED' || s.status === 'CHANGE-REQUESTED'),
        },
    ],

    ['reviewer-proposal-review', { when: (s) => s.status === 'PENDING-REVIEW' }],

    // DRAFT shouldn't reach a reviewer, but the table stays total.
    ['study-overview', { when: () => true }],
] as const satisfies ReadonlyArray<ScreenRuleEntry>
