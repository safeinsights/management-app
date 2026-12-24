# Study Screen Logic

How the app decides **which screen a researcher or reviewer sees, which link/pill the
dashboard shows, and which status label is displayed** for a given study.

All of this logic lives in one pure module — `src/lib/study-screen/` — with **no React, DB, or
Next imports**. It takes raw study rows in and returns plain decisions out, so the whole machine
is unit-testable with object literals. The app layer (pages, dashboard) only fetches data, calls
the resolvers, and renders the result.

> Background and rationale: `docs/plans/2026-06-22-study-screen-state-machine-design.md`
> (researcher) and `docs/plans/2026-06-23-reviewer-screen-state-machine-design.md` (reviewer).

---

## Why a state machine

Before this, four places each re-derived overlapping state from incomplete inputs:

- `use-study-href.ts` — dashboard guessed _which URL_ to open.
- `view/page.tsx` — a nested if-cascade keyed on `?from=` query params + status ordering.
- `review/page.tsx` — a parallel reviewer cascade with its own `?from=` cases.
- `study-row.tsx` (via `use-study-status.ts`) — pill + row highlight, with their own recency logic.

They drifted, and most past bugs traced to code reading **"the newest status"** when status rows
can arrive **out of order**. The fix: derive everything **once**, from the whole status set.

### The core invariant: statuses are a set, not a sequence

`jobStatusChange.createdAt` defaults to `now()` (constant within a transaction, so sibling rows
tie), v7 UUIDs aren't reliably monotonic inside a millisecond, and webhook statuses
(`CODE-SCANNED`, results, execution) can arrive late. **So `statusChanges[0]` is never safe.**

Therefore the projection only asks **existence** (`some(status === X)`) and **count**
(how many `X`) questions about a job's statuses, never "what is the newest one." The status writer
is the one place that orders rows; it stores the result on the job as `studyJob.currentStatus`,
`studyJob.round` and `studyJob.statusChangedAt` (see "Job status transitions").

Two axes, resolved differently:

| Axis                                     | Ordering matters? | Resolved by                                         |
| ---------------------------------------- | ----------------- | --------------------------------------------------- |
| **Across jobs** (which round is current) | Yes               | `latestJobQuery`: highest `studyJob.round`, then id |
| **Within the latest job** (which phase)  | No                | set-existence / counting on the log                 |

An outputs decision closes the round, so the next code opens a **new `studyJob`**; a change request
keeps the same job (see "Job round semantics"). A multi-round study has multiple jobs, and **only the
latest job feeds the phase facts**: earlier rounds are history. `latestJobQuery({ submitted: true })`
and `latestJob` skip a job whose `currentStatus` is still `INITIATED`, so a round that has only just
opened does not mask the code under review. The dashboard uses the plain form and tracks the current
round. `studyJob.createdAt` is moved for file staleness only and never selects the latest job.

---

## The pipeline

```
                            DB
                            │
        rawStudyStateForStudy(studyId)        ← single query, study row + jobs + statusChanges
                            │
                       RawStudyState           ← raw rows; order NOT significant
                            │
                   projectStudyState()         ← disambiguate ONCE (set/count, never recency)
                            │
                        StudyState             ← flat booleans/enums; "latest job" facts
                            │
        ┌───────────────────┼────────────────────┐
        ▼                   ▼                    ▼
  resolveScreen()   resolveDashboardAction()  resolvePillStatus()
  (role screen rules)  (DASHBOARD_RULES)       (priority walk)
        │                   │                    │
        ▼                   ▼                    ▼
  ScreenDescriptor    DashboardAction         StatusLabel
        │
  SCREEN_COMPONENTS[descriptor.screen]   ← registry maps id → React component
        │
   rendered screen
```

Every consumer reads from the **same** `StudyState`, which is what keeps routing, the link and the
pill from drifting apart.

---

## Stage 1 — Projection (`state.ts`)

`projectStudyState(raw): StudyState` collapses raw rows into flat, already-disambiguated facts.

**Picking the latest job** (`latestJob`): take `max(id)` among jobs that have been _submitted_
(any non-`INITIATED` status); fall back to all jobs only if none are submitted. This stops a
baseline-only `INITIATED` job (an IDE launch / file upload that lands after a reviewed
submission) from masking the real code decision.

**Live code decision** — count-based, order-independent:

```
submittedCount = # CODE-SUBMITTED on latest job
decisionCount  = # decision statuses on latest job   (CODE-APPROVED/REJECTED/CHANGES-REQUESTED)
hasLiveDecision = decisionCount > 0 && decisionCount >= submittedCount
codeDecision   = hasLiveDecision ? highest-priority decision present : null
```

Decision priority: **`CODE-APPROVED` > `CODE-REJECTED` > `CODE-CHANGES-REQUESTED`** (approval is
permanent and wins if several ever coexist).

Why counting rather than "is a decision present?": the normal path opens a new job per round, so
the latest job has exactly one round. But a same-job resubmission shape can exist —
`CODE-SUBMITTED → decision → CODE-SUBMITTED`. There the newer `CODE-SUBMITTED` tips
`submittedCount` past `decisionCount`, so the prior decision is **no longer live** and the study
correctly reads "under review again." Counting handles both shapes and is permutation-invariant
(verified by `state.shuffle.test.ts`).

**Other key facts:**

- `hasAnyJob` = a job row exists. A draft that launched the IDE from Explore example data has one
  and keeps it through review, so this alone does not mean the study has code.
- `hasCodeRound` = `hasAnyJob && (status === 'APPROVED' || hasSubmittedCode)`: the job carries a
  code round. The dashboard and pill rules read this, never `hasAnyJob` alone. The one reader of
  `hasAnyJob` is the `requireOpenedCodeRound` gate, which asks only whether a job row exists.
- `hasSubmittedCode` = latest job has `CODE-SUBMITTED`.
- `codeAwaitingDecision` = `hasSubmittedCode && codeDecision === null`.
- `isExecuting` = latest job has a running status (`JOB-PROVISIONING/PACKAGING/READY/RUNNING`).
- `hasResults` / `resultsApproved` / `resultsRejected` / `resultsErrored` — results statuses are
  terminal-and-permanent for their job (pure existence; no counting).
- `hasStep2Progress` = the DRAFT reached Step 2 of the proposal wizard, from **either** persistence
  layer: a written Step 2 column (`draftHasStep2Progress`) or an existing Step 2 collaborative
  document (`hasStep2CollabDoc`, see `server/db/step2-collab-doc.ts`). Both are needed because
  collaborative Step 2 autosaves into Yjs and flushes the columns only on Previous / View as
  reviewer / Submit, so the columns alone under-report progress (OTTER-572). A round job counts
  too: launching the IDE from the Explore example data tab opens one before any proposal text
  exists. Gated on `isDraft`: none of these clears itself on submit, so a non-DRAFT study reports
  `false` regardless.
- `nextCodeRoundInDraft` = the newest job, **`INITIATED` included**, is `INITIATED` on a round
  above 1: Edit code reopened the code after a `FILES-*` decision closed the round, and nothing is
  submitted on the new round yet. Read off the newest job rather than `latestJob`, so the dashboard
  row (which carries only that job) and `/code` agree. Only `openStudyJob` numbers an `INITIATED` job
  past round 1; a change request raises the round of the job it was made on (OTTER-1073).

---

## Stage 2 — Screen resolution (`researcher-screen-rules.ts` / `reviewer-screen-rules.ts` + `resolve.ts`)

`resolveScreen(role, state, ctx)` walks an **ordered, first-match-wins** rule table,
**selected by `role`** (`role === 'reviewer' ? REVIEWER_SCREEN_RULES : RESEARCHER_SCREEN_RULES`).
Order is display precedence; each table ends with `when: () => true`, so the function is **total**
for both roles. Both tables read the **same** `StudyState` — only the projection feeds them, never
raw jobs.

**Researcher table (`researcher-screen-rules.ts`):**

| #   | When                                                                                | Screen                    |
| --- | ----------------------------------------------------------------------------------- | ------------------------- |
| 1   | `isErroredOutputsSharedOutcome` (`resultsErrored && resultsApproved`)               | `outputs-errored-shared`  |
| 2   | `isFeedbackOnlyOutcome` (`resultsRejected`)                                         | `outputs-feedback`        |
| 3   | `isOutputsSharedOutcome` (`resultsApproved && !resultsRejected && !resultsErrored`) | `outputs-shared`          |
| 4   | `isAwaitingOutputsReviewOutcome` (clean `RUN-COMPLETE`, no `FILES-*` decision)      | `outputs-awaiting-review` |
| 5   | `codeDecision === 'CODE-APPROVED'` (from approval onward, stage or not — OTTER-673) | `outputs-pending`         |
| 6   | `codeDecision === 'CODE-APPROVED'` (only via `/view/code`, walking back)            | `code-approved`           |
| 7   | `codeDecision === 'CODE-CHANGES-REQUESTED'` or `'CODE-REJECTED'`                    | `code-feedback`           |
| 8   | `codeAwaitingDecision`                                                              | `code-under-review`       |
| 9   | `status === 'APPROVED' && !hasSubmittedCode`                                        | `proposal-feedback`       |
| 10  | `status === 'PENDING-REVIEW'`                                                       | `study-overview`          |
| 11  | `status` ∈ `CHANGE-REQUESTED`/`REJECTED`/`APPROVED` (decided; APPROVED has code)    | `proposal-feedback`       |
| 12  | `isDraft`                                                                           | `study-overview`          |
| 13  | fallback                                                                            | `study-overview`          |

Researcher precedence note (OTTER-695, OTTER-696, OTTER-697, OTTER-688): the three outputs-decision
rules are grouped above `outputs-awaiting-review` for readability, not for precedence.
`isAwaitingOutputsReviewOutcome` excludes every decided run in its own predicate (OTTER-785), so #4 is
disjoint from the three and its position below them decides no screen. They
split the decision across run outcome × decision: #1 is an errored run whose outputs were **shared**
(the researcher decrypts to diagnose), #2 is an errored or clean run whose outputs were **withheld**,
#3 is a clean run whose outputs were **shared**. #1 and #3 render **one component**,
`SharedOutputsScreen`, keyed on the resolved `ScreenId` (the same shape `CodeDecisionScreen` uses for
`code-approved`/`code-feedback`); they differ in the routing predicate and in both banner phases — a
clean share concludes (success), an errored share still needs a resubmit (action, OTTER-781). All
three screens' banner copy lives in `src/lib/study-banners.ts` with every other status banner
(OTTER-699): `researcherSharedOutputsBanner` for #1/#3, `researcherOutputsFeedbackBanner` for #2.
`outputs-awaiting-review` (#4) serves exactly one researcher state: an undecided `RUN-COMPLETE`,
waiting on the reviewer. It renders the STEP 4 "Verify outputs" card with
`researcherOutputsAwaitingReviewBanner`, which names the data partner and dates the banner from the
`RUN-COMPLETE` row (OTTER-785).

The three predicates are **mutually disjoint** (see `isOutputsSharedOutcome`), so their order relative
to each other carries no meaning either. Disjointness still matters for a
job carrying BOTH `FILES-*` rows, which `submitOutputsDecisionAction` refuses but the QA status route
and the legacy approve/reject actions can write: `isOutputsSharedOutcome` excludes `resultsRejected`
so #2 keeps it, and the conservative feedback-only page is what the researcher sees. The one overlap
left is an errored job with both rows, where #1 and #2 both match and order does decide;
`state.test.ts` pins it.

**Reviewer table (`reviewer-screen-rules.ts`)** — transcribes the legacy `review/page.tsx`
cascade with the `?from=` cases removed (those became routing, not screen-selection):

| #   | When                                                                                | Screen                       |
| --- | ----------------------------------------------------------------------------------- | ---------------------------- |
| 1   | `isOutputsReviewElsewhere` (fusion studies: another Data Partner decides next)      | `reviewer-outputs-waiting`   |
| 2   | `awaitingFilesDecisionOnError`                                                      | `reviewer-outputs-errored`   |
| 3   | `resultsDisplayStatus === 'RUN-COMPLETE'`                                           | `reviewer-outputs-available` |
| 4   | `hasResults`                                                                        | `reviewer-outputs-decided`   |
| 5   | `codeDecision === 'CODE-APPROVED'` (from approval onward, stage or not — OTTER-673) | `reviewer-outputs-pending`   |
| 6   | `codeDecision !== null` (only via `/review/code` for CODE-APPROVED, walking back)   | `reviewer-code-feedback`     |
| 7   | `codeAwaitingDecision`                                                              | `reviewer-code-review`       |
| 8   | `!hasSubmittedCode && status` ∈ `APPROVED`/`REJECTED`/`CHANGE-REQUESTED`            | `reviewer-proposal-feedback` |
| 9   | `status === 'PENDING-REVIEW'`                                                       | `reviewer-proposal-review`   |
| 10  | fallback                                                                            | `study-overview`             |

`reviewer-outputs-errored` (#2) has two shapes, decided by whether the job carries an encrypted
artifact describing the run's own outcome: an `ENCRYPTED-RESULT`, or an encrypted error log
(OTTER-524). With one, the reviewer enters their security key as usual. With none, a run that failed
before producing anything, there is nothing a key could open, so the screen skips the key step and
offers the decision directly with `Share outputs and feedback` disabled: only `Share feedback only`
can be honored. Without that escape the round could never be closed, and the researcher would sit on
`outputs-pending` ("code is running") indefinitely. The bypass is opt-in per screen and deliberately
NOT set on `reviewer-outputs-available`: for a completed run, missing artifacts mean delivery went
wrong rather than that there is nothing to review. It is also keyed on the job's own files, never on
the artifact fetch returning empty, since that also happens when the reviewer has no registered key.

The security scan log does not count towards that gate. It is written by the code scanner at
submission and is already surfaced on the code review step, so it says nothing about a run: an
errored job carrying only a scan log has nothing to review here, and offering to share it as the
run's outputs would repeat the conflation this card fixed.

The same screen's banner no longer promises error logs unconditionally. When the job holds an error
log a reviewer's key can open, the banner is a single sentence, `Enter your security key below to
access the outputs and see what went wrong.` (OTTER-769): entering the key is the whole of what the
reviewer does next, and the log itself carries the detail. In every other case it names the stage that
failed, derived from the status history (`JOB-PACKAGING` without `JOB-READY` means packaging failed;
`JOB-RUNNING` means the code ran; a job that errored before packaging even started is told neither,
since `/api/services/job-scan-results` and `/api/job/[jobId]` can both record `JOB-ERRORED` first).
It then says what can honestly be said about a log: how to open it, that there is none, that there is
none but the results still need a key, or that one exists in a form this screen cannot display (a
pre-#764 legacy row, or the plaintext twin of a log whose encrypted half never stored). The
decryptable question is asked first, so an ordinary packaging failure, which stores both halves of
one log, is reported as readable rather than as one this screen cannot display. Each of those
sentences carries a key step or not according to whether a job also holds a decryptable artifact,
since it can hold both. They are derived from the same file list and the same predicate as the key
gate, so the banner cannot instruct the reviewer to use a form that is not rendered, nor drop the
instruction while the form renders.

The stage sentence is replaced by a more specific one when a build service reported a failure class
it recognizes, such as an unavailable base image. Only classified codes are rendered: the value is
read through a reviewer-scoped query (never the shared job queries, which the submitting researcher
can reach), that query selects only known codes so a later code-less or free-text `JOB-ERRORED` row
cannot mask one, and anything unrecognized still falls back to the stage sentence. Service-supplied
text is never echoed, which keeps AWS and deployment detail off a screen another organization reads.
A job holding both a readable log and a recognized reason shows the single OTTER-769 sentence
instead, since the reason it would otherwise name is in the log the key opens.

`reviewer-outputs-decided` (#4) hides its post-decision `View outputs again` key form when the job
holds no encrypted artifact describing the run's outcome, for the same reason: an errored run can now
be closed out having produced nothing, and returning here would ask for a key no key holder could
satisfy. It is the same gate as the errored screen, on the same predicate. A decided job whose sole
encrypted artifact is a scan log therefore loses the re-decrypt too, because that form promises the
run's outputs and a submission-time scan log is not one. Only the key form goes: the `Code run`
card stays, with the latest run's `Reviewer feedback` inside it, so the decision's feedback is never
hidden behind the key. Earlier runs' feedback is shown only in their code run history rows.

Precedence notes: errored/available/decided form a priority chain (#2–#4) — an errored run with no
decision is claimed first, then an undecided completed run, then any remaining `hasResults` state
(which, by exclusion, is always a decided result — OTTER-677); `isExecuting` (#5) out-ranks a
present code decision (#6 — `CODE-APPROVED` is always present once execution starts); and the
proposal-feedback rule is gated on `!hasSubmittedCode` so the code rules own the screen once code
exists.

**OTTER-727 — the hidden agreements gate.** A `reviewer-agreements` rule used to sit between #6 and
#7, claiming `codeAwaitingDecision && !reviewerAgreementsAcked` so a Data Partner had to ack before
the review page rendered. It was removed when the Agreements page was hidden: #7 now owns the whole
`codeAwaitingDecision` state (its predicate is the same one minus the ack clause). The `ScreenId`,
its `SCREEN_COMPONENTS` entry and `_screens/reviewer-agreements-screen.tsx` are deliberately
**retained but unreachable** — restoring the gate means re-adding that one rule entry (plus the
back-edges that were re-pointed). The gate was always intended to give way to `legal_document` SLA
acknowledgements (SHRMP-273); OTTER-727 hides the placeholder ahead of that ack frontend shipping.

Each rule decides only **which** screen renders; the leaf view owns its own back/forward
buttons. No query param feeds into screen selection — `resolveScreen` is a pure `state → screen`
function, so `/view` always renders the study's latest natural screen and revisitable pages no longer
redirect.

**Walking back (OTTER-614).** Because the screen derives purely from state, an advanced study's
`/view` always lands on its latest screen. The one earlier screen that needs its own address is the
post-decision **code** view, at **`/view/code`** (served by `resolveResearcherCodeScreen`): it 404s
until the study reaches the code stage, so it can't jump ahead. Proposal is `/submitted`; results is
plain `/view`.

### Screen registry (`_screens/registry.ts`)

`SCREEN_COMPONENTS` maps every `ScreenId` (researcher **and** the six `reviewer-*` ids) to a React
component, typed as a total `Record<ScreenId, ScreenComponent>` so a missing screen is a **compile
error**, not a runtime throw. Both pages dispatch through the shared `renderStudyScreen` helper
(`_screens/render-screen.tsx`), which resolves the descriptor and awaits the mapped component
(screens may be async server components that load their own data):

```ts
// view/page.tsx → role: 'researcher'   |   review/page.tsx → role: 'reviewer'
return renderStudyScreen({ role, raw: rawStudyState, study, orgSlug, studyId })
```

The `reviewer-*` components are **thin adapters** over the existing reviewer views
(`ProposalReviewView`, `PostFeedbackView`, `CodeReview`, `StudyDetailsReviewer`, `AgreementsPage`) —
each fetches its own feedback/job data, exactly as the researcher screens do. Two `ScreenId`s share
a component on each side: `code-approved`/`code-feedback` → `CodeDecisionScreen` (researcher), and
`reviewer-code-feedback` branches internally on the decision for the reviewer. `outputs-pending` →
`OutputsPendingScreen` (researcher) and `reviewer-outputs-pending` → `ReviewerOutputsPendingScreen`
share a `guardSubmittedJob` helper for the submitted-job precondition; each reads the execution stage or approval date it displays off the job itself.

---

## Stage 2b — Step navigation (`nav.ts` + `components/study/step-navigation.tsx`)

The in-content "Previous step / Next step / Back to my studies" row (OTTER-673) is a second rule
table keyed on the **same** `StudyState`, one per role: `RESEARCHER_STEP_NAV` and
`REVIEWER_STEP_NAV`, both `Record<ScreenId, NavRule>` so a screen without an entry is a compile
error. The dispatcher (`_screens/render-screen.tsx`) resolves it **once** per request through
`resolveScreenNav(role, screen, state, ctx)` and passes `nav` (plus `phasedNav`, the same nav with
only `Previous step` while a security key is still required) in `ScreenComponentProps`. Screens
never derive nav themselves: they hand what they are given to `StepNavigation`, which only lays it
out. Routes that pin a screen rather than resolve one (`/submitted`, `/review/proposal`) go through
the same dispatcher via `renderScreenById`, so they share the prop set.

The spec's governing rule: every state carries **exactly one solid button**, so no screen is a dead
end. A Submit / View action that opens a modal or decrypts is not navigation and stays with its form
(passed to `StepNavigation` as `formAction`); such screens legitimately return only `Previous step`.
"Previous step" is anchored **per phase**, not to the page the user arrived from, which keeps the
table a pure function of state. The one exception is a step back from an edit page (OTTER-673): the
page it lands on has the same state as when it is reached from the status page, but its `Next step`
must return to the edit page. So Edit code steps back with `?from=edit-code`, and `/submitted` reads
it into `NavCtx.from`. It lasts one hop, and a page ignores it once the edit page would no longer
render. A round Edit code reopened needs no origin: while it is in draft, `/submitted` returns to
`/resubmit` from any entry (OTTER-1073).

A submitted proposal has no `Previous step` (OTTER-1093): not on `/submitted` in any state, and not on
Edit proposal. Of the proposal pages, only the draft's Step 2 steps back to Step 1.

**Researcher table:**

| Screen                                       | back → (`Previous step`, subtle) | forward (solid unless noted)                                                                                                                                                                                                                     |
| -------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `study-overview` (submitted)                 | —                                | `Back to my studies` (draft: empty, the wizard footer owns forward)                                                                                                                                                                              |
| `proposal-feedback`                          | —                                | code submitted: `Next step` → `/view/code` (`from=edit-code` and `canResearcherResubmitCode`, or `isCodeResubmissionInDraft`: → `/resubmit`); CHANGE-REQUESTED: `Edit proposal`; REJECTED: `Back to my studies`; APPROVED: `Next step` → `/code` |
| `code-under-review`                          | `/submitted`                     | `Back to my studies`                                                                                                                                                                                                                             |
| `code-approved`                              | `/submitted`                     | `Next step` → `/view` (unconditional: `/view` serves outputs from approval)                                                                                                                                                                      |
| `code-feedback`                              | `/submitted`                     | CHANGES-REQUESTED: `Edit code` → `/resubmit`; REJECTED: `Back to my studies`                                                                                                                                                                     |
| `outputs-pending`                            | `/view/code`                     | `Back to my studies`                                                                                                                                                                                                                             |
| `outputs-feedback`, `outputs-errored-shared` | `/view/code`                     | `Edit code`                                                                                                                                                                                                                                      |
| `outputs-awaiting-review`                    | `/view/code`                     | `Back to my studies` (waiting on the reviewer, so nothing is ahead)                                                                                                                                                                              |
| `outputs-shared`                             | `/view/code`                     | approved: `Edit code` (outline) + `Back to my studies`; rejected: `Edit code`; not resubmittable: `Back to my studies`                                                                                                                           |

**Reviewer table:**

| Screen                                             | back → (`Previous step`, subtle) | forward (solid)                                                            |
| -------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------- |
| `reviewer-proposal-review`                         | —                                | — (`Submit decision` is the form's)                                        |
| `reviewer-proposal-feedback`                       | —                                | code submitted: `Next step` → `/review/code`; else `Back to my studies`    |
| `reviewer-agreements`                              | —                                | — (unreachable since OTTER-727)                                            |
| `reviewer-code-review`                             | `/review/proposal`               | — (`Submit decision` is the form's)                                        |
| `reviewer-code-feedback`                           | `/review/proposal`               | CODE-APPROVED: `Next step` → `/review` (always); else `Back to my studies` |
| `reviewer-outputs-pending`, `-waiting`, `-decided` | `/review/code`                   | `Back to my studies`                                                       |
| `reviewer-outputs-errored`, `-available`           | `/review/code`                   | — (`View` / `Submit decision` are the panel's)                             |

`/submitted` is the anchor every code-phase "Previous step" walks back to, so it pins
`proposal-feedback` (`renderScreenById`) rather than going through `resolveScreen`, which would
forward-jump to a code screen for the same state.

`/code` is a form route, not a dispatcher screen, so it has no `ScreenId` and resolves its own nav
through `codeSubmissionNav(status, ctx)`. Submitting is form-owned, so `Previous step` is the only
navigation it carries: anchored to `/submitted` once the proposal is `APPROVED`, and to `/edit`
before that.

`/resubmit` (Edit code) is a form route too. `Resubmit code for review` belongs to the form.
`codeResubmissionNav(state, ctx)` always supplies `Previous step` → `/submitted?from=edit-code`, the
approved proposal, past the code step Edit code was opened from (OTTER-673); the footer flushes the
note draft before following it. It adds an outline `View outputs` → `/view` only when
`isOutputsDecided`: the round was reopened from the outputs step, so `/view` serves the latest outputs
screen. Edit code reached from `CODE-CHANGES-REQUESTED` gets no `View outputs` (OTTER-837). Once
`canResearcherResubmitCode` is false (Back after resubmitting, a teammate's resubmit, a stale link)
the page redirects to `/view` instead of rendering (OTTER-949).

`/edit-and-resubmit` (Edit proposal) has no step navigation: its footer carries only `View as
reviewer` and `Resubmit proposal` (OTTER-1093).

`/edit` (Step 1) takes no step nav: for a submitted study its CTA is `Next step`, which always goes to
`/submitted`. Neither `/submitted` nor Edit proposal links to Step 1.

Being outside the screen table does not put `/code` outside the state machine. It renders **view-only**
once `canResearcherSubmitCodeForReview` (`eligibility.ts`) is false — that is, before the proposal
is `APPROVED`, or once the round has a `CODE-SUBMITTED`, whatever the reviewer has decided since —
because its confirmation modal promises no changes after submitting (OTTER-693). `study.status`
stays `APPROVED` through submission, so the answer comes from the job statuses, not the study row.
Post-decision editing lives on `/resubmit`, gated by `canResearcherResubmitCode`, which requires a
resubmission note. Both rules are enforced server-side as well as in the page:
`requireUnsubmittedCodeRound` guards `submitStudyCodeAction`, and `requireChangeableCodeFiles`
guards every delete and main-file action, and IDE launch through `requireLaunchableIde` (`server/study-code-gate.ts`). Its rule,
`canResearcherChangeCodeFiles`, is the union of the two plus a `DRAFT`, whose Explore example data
tab launches the IDE before the proposal is submitted; a proposal under review, needing revision or
declined cannot change files. Uploads have their own guard, `requireUploadableCodeFiles`
(`canResearcherUploadCodeFiles`), which also requires `APPROVED`: Explore example data has no upload.
The one exception: while a round reopened by Edit code is in draft (`isCodeResubmissionInDraft`:
`nextCodeRoundInDraft` and `canResearcherResubmitCode`), `/code` redirects to `/resubmit`, where that
round is resubmitted, instead of showing the decided round view-only (OTTER-1073).

### Fusion studies: one job per Data Partner

Each source of a fusion study has its own job and is decided on its own, so the state machine runs on
one side at a time. The researcher's `/view`, `/view/code` and `/submitted` follow
`researcherFacingSource` (`server/fusion/code.ts`): a source that asked for changes first; then, once
the study's own code is approved, a source still reviewing; otherwise the study's own code. The
researcher dashboard row applies the same rule (`isResearcherFacingJob`, `server/db/latest-job.ts`).

`/resubmit` is open while any side may be resubmitted (`resubmittableCode`). It shows the files, the
feedback and the one note for exactly those sides; the others keep their code and their approval.
A source's files have guards of their own: `requireChangeableSourceFiles` and
`requireUploadableSourceFiles`. The IDE holds every side's files, so `requireLaunchableIde` opens it
while any side may change.

When a run fails, every side's job ends `JOB-ERRORED` and the destination's reviewers get the errored
outputs screen. Besides a decision it offers `Run again` (`server/fusion/run-again.ts`), which keeps
every approval. Each side gets a new job of the same round (`repeatApprovedJob`), because the errored
facts above are read as a set and would stay true on the old one. The new job copies the approved code
and the original submission and approval rows; the failed job stays undecided in the code run history.
`Run again` is gone once a Data Partner has decided on the failed run's outputs.

**Outputs review.** Only the destination's job has outputs, and every Data Partner decides on them
(`server/fusion/outputs.ts`): the destination first, then the sources in any order. Each decision is a
`fusion_review_decision` row on the destination's job. The first decision not to share, or the last
approval, writes one comment with everyone's feedback and closes every side's job with the same `FILES-*`
row. Until then the lab sees **Awaiting outputs**. `outputsReviewTurn` is where that stands for the Data
Partner looking at the study: `not-ready` (its own side finished before the destination, so its
`RUN-COMPLETE` is ignored and the code still reads as running), `waiting`, `open` or `decided`. It is
`open` for an ordinary study. `waiting` and `decided` show `reviewer-outputs-waiting` and the badge
**Outputs in review**. A source can open the files only after the destination approved them, so a run the
destination withheld is never readable by a source, also not from the code run history.

`Back to my studies` always goes to the personal `/dashboard` (My studies), for both roles. The spec
routes this exit to one fixed destination, never back to the entry point, so neither the page nor
the route carries an entry marker (OTTER-805).

## Stage 3 — Dashboard action (`dashboard-rules.ts`)

`resolveDashboardAction(role, state, ctx)` is the same first-match pattern, returning the
`{ href, secondaryAction? }` for a researcher row. Since OTTER-617 the dashboard has no action
column: `href` is the study title link, and `secondaryAction: 'delete-draft'` puts the draft bin beside
the status badge for the draft's author. A reviewer row's title links to `studyReview`. The table is
faithful to the old `useStudyHref`.

| #   | When                                                                               | Link                               |
| --- | ---------------------------------------------------------------------------------- | ---------------------------------- |
| 1   | `isDraft && hasStep2Progress`                                                      | `studyProposal` (+ `delete-draft`) |
| 2   | `isDraft`                                                                          | `studyEdit` (+ `delete-draft`)     |
| 3   | `nextCodeRoundInDraft`                                                             | `studyResubmit`                    |
| 4   | `hasCodeRound && !hasSubmittedCode`                                                | `studyCode`                        |
| 5   | `hasCodeRound`                                                                     | `studyView`                        |
| 6   | `APPROVED && researcherAgreementsAcked`                                            | `studyCode`                        |
| 7   | post-submission status (`PENDING-REVIEW`/`APPROVED`/`REJECTED`/`CHANGE-REQUESTED`) | `studySubmitted`                   |
| 8   | fallback                                                                           | `studyView`                        |

Rule 1 is the draft-resume rule (OTTER-572): a draft left on Step 2 reopens on Step 2, and only a
draft that never got there lands on the Step 1 data-partner picker. `/edit` itself stays
redirect-free so Step 2's Previous button remains a working escape hatch.

Rule 3 precedes the code-draft rule. The dashboard reads the current round, so a round Edit code
reopened after an outputs decision is still a **Code draft**, but `/code` serves the decided round
view-only and its Submit is the first submission, not a resubmission with a note. The row opens Edit
code instead (OTTER-1073).

Rules 4 and 5 read `hasCodeRound`, not just a job, because a draft that launched the IDE from
Explore example data keeps that round job through review: a proposal under review, needing revision
or declined still opens `/submitted` (rule 7). Rule 4 takes the approved round with no submission,
so rule 5 is left with submitted code. A study a code rejection ended is `REJECTED` with submitted
code, and keeps opening `/view`.

---

## Stage 4: Pill (`pill.ts`)

`resolvePillId(role, state)` runs an ordered rule table, the same first-match-wins contract Stage 2
uses, and returns a `PillId`. `resolvePillStatus(role, state, names)` then resolves that id against
`PILL_PRESENTATION` in `lib/status-labels.ts`, which owns the label, the tooltip and the color.

The pill cannot be keyed on a status value alone, which is why it has a table rather than a map
(OTTER-698). Four cases need facts a single status does not carry:

- one researcher label, **Code processing**, spans `JOB-PACKAGING`, `JOB-READY` and `JOB-RUNNING`;
- `JOB-ERRORED` reads **Awaiting outputs** to a researcher until a reviewer records a `FILES-*`
  decision, then **Code errored** (OTTER-598);
- a `FILES-*` decision reads **Outputs need review** to a researcher until the lab reads it, then
  **Outputs reviewed**, which is what the `RESULTS-VIEWED` job status records. Reading means
  decrypting for `FILES-APPROVED` and opening the page for `FILES-REJECTED`; an errored run never
  gets there (OTTER-999);
- a reviewer sees **Outputs reviewed** as soon as they submit the decision on a clean run, because
  they made it. An errored run stays **Code errored** for the reviewer after they share feedback
  only or logs and feedback, as it does for the lab (OTTER-1100).

`RESULTS-VIEWED` is the one status a user's reading writes, appended to the latest job by
`markOutputsDecisionViewedAction`. For feedback-only, a client leaf (`MarkOutputsDecisionViewed`)
fires it when the page mounts; a render-time write would also fire on link prefetch. For shared
outputs, `SharedOutputsPanel` fires it with `decrypted: true` once a key opens the files, because a
visit to still-encrypted outputs is not a review (OTTER-999). The action writes only for a member of
the submitting org, only once a `FILES-*` decision exists, never for a `FILES-APPROVED` call without
`decrypted`, never on a `JOB-ERRORED` job, and once per job: the status writer locks the job and
skips `RESULTS-VIEWED` when the job already has one, so two reads that overlap still write one row
(see "Job status transitions"). A partial unique index cannot do this, because its predicate has to
name `RESULTS-VIEWED`, which the migration before it adds in the same transaction. Postgres refuses the enum literal as an unsafe use
of a new value, and `status::text` as a non-IMMUTABLE index predicate. A job status rather than a study
column because a resubmission opens a new job, so the fact resets per round without any clearing
logic.

The projection also exposes `executionStage`, read from `furthestStage` in `study-job-status.ts`,
which keeps pipeline order in the one file that already owns it. The reviewer's per-stage badges
therefore never read the status log's order. `currentExecutionStage`, which the reviewer's outputs
pending screen reads, picks its stage with the same helper, so the badge and the screen agree.

Stale code decisions are dropped by the projection, not the table, so a resubmission reads as
submitted rather than as the prior round's decision (OTTER-641).

Both tables end in an unconditional rule, so the pill can never be undefined. `ARCHIVED` reaches
that neutral fallback in both, because the design has no badge for it.

The spec names backend states conceptually; none of them is a new stored value except
`RESULTS-VIEWED`:

| Spec BE status                                | Stored as                                                  |
| --------------------------------------------- | ---------------------------------------------------------- |
| `proposal-initiated`                          | `study.status = DRAFT`                                     |
| `proposal-pending-review`                     | `PENDING-REVIEW`                                           |
| `proposal-needs-revision`                     | `CHANGE-REQUESTED`                                         |
| `proposal-approved` / `proposal-declined`     | `APPROVED` / `REJECTED`                                    |
| `code-initiated`                              | an `INITIATED` job row with no `CODE-SUBMITTED`            |
| `code-pending-review`                         | `CODE-SUBMITTED` awaiting a decision                       |
| `code-needs-revision` / `code-approved`       | `CODE-CHANGES-REQUESTED` / `CODE-APPROVED`                 |
| `job-packaging` / `job-ready` / `job-running` | the `JOB-*` rows (`JOB-PROVISIONING` reads as queued)      |
| `job-errored` / `job-error-shared`            | `JOB-ERRORED` without / with a `FILES-*` row               |
| `results-pending-review` / `results-shared`   | `RUN-COMPLETE` undecided / a `FILES-*` row                 |
| `results-reviewed`                            | `FILES-*` (reviewer) or `FILES-*` + `RESULTS-VIEWED` (lab) |

The `INITIATED` job behind `code-initiated` is opened by the first IDE launch (Launch IDE or the
table pencil) or code upload, never by opening `/code`: the starter-code preload copies and stars
the template without opening a round, and `submitStudyCodeAction` refuses until a round is open
(OTTER-698).

### Researcher pill table (`researcher-pill-rules.ts`)

| #   | Condition                                                          | Pill                      |
| --- | ------------------------------------------------------------------ | ------------------------- |
| 1   | `resultsErrored` and a `FILES-*` decision exists                   | `code-errored`            |
| 2   | a `FILES-*` decision exists and `resultsViewed`                    | `outputs-reviewed`        |
| 3   | a `FILES-*` decision exists                                        | `outputs-need-review`     |
| 4   | `isAwaitingOutputsReviewOutcome` or `awaitingFilesDecisionOnError` | `outputs-awaiting`        |
| 5   | `isExecuting`                                                      | `code-processing`         |
| 6   | `codeDecision === 'CODE-APPROVED'`                                 | `code-approved`           |
| 7   | `codeDecision === 'CODE-REJECTED'`                                 | `code-declined`           |
| 8   | `codeDecision === 'CODE-CHANGES-REQUESTED'`                        | `code-needs-revision`     |
| 9   | `codeAwaitingDecision`                                             | `code-submitted`          |
| 10  | `hasCodeRound && !hasSubmittedCode`                                | `code-draft`              |
| 11  | `status === 'APPROVED'`                                            | `proposal-approved`       |
| 12  | `status === 'REJECTED'`                                            | `proposal-declined`       |
| 13  | `status === 'CHANGE-REQUESTED'`                                    | `proposal-needs-revision` |
| 14  | `status === 'PENDING-REVIEW'`                                      | `proposal-submitted`      |
| 15  | fallback                                                           | `proposal-draft`          |

### Reviewer pill table (`reviewer-pill-rules.ts`)

| #   | Condition                                             | Pill                          |
| --- | ----------------------------------------------------- | ----------------------------- |
| 1   | `resultsErrored`                                      | `code-errored`                |
| 2   | `isAwaitingOutputsReviewOutcome`                      | `outputs-need-review`         |
| 3   | `resultsApproved` or `resultsRejected`                | `outputs-reviewed`            |
| 4   | `executionStage === 'JOB-RUNNING'`                    | `code-running`                |
| 5   | `executionStage` is `JOB-READY` or `JOB-PROVISIONING` | `code-queued`                 |
| 6   | `executionStage === 'JOB-PACKAGING'`                  | `code-preparing`              |
| 7   | `codeDecision === 'CODE-APPROVED'`                    | `code-approved`               |
| 8   | `codeDecision === 'CODE-REJECTED'`                    | `code-declined`               |
| 9   | `codeDecision === 'CODE-CHANGES-REQUESTED'`           | `code-revision-requested`     |
| 10  | `codeAwaitingDecision`                                | `code-needs-review`           |
| 11  | `hasCodeRound && !hasSubmittedCode`                   | `code-awaiting`               |
| 12  | `status === 'APPROVED'`                               | `proposal-approved`           |
| 13  | `status === 'REJECTED'`                               | `proposal-declined`           |
| 14  | `status === 'CHANGE-REQUESTED'`                       | `proposal-revision-requested` |
| 15  | `status === 'PENDING-REVIEW'`                         | `proposal-needs-review`       |
| 16  | fallback                                              | `proposal-draft`              |

Rows carry no status-based highlight. A row's only emphasis is the per-person unread dot
(OTTER-838): `isStudyUnread` in `lib/study-screen/dashboard-raw-state.ts` compares
the row's Last updated value with the viewer's last visit, and the badge already says who must act.
The visit is stored per person and per org (OTTER-1078), so a person in both the lab and the Data
Partner of a study clears the dot only on the side they opened it from.

> `code-declined` has no row in the product spec, because the reject action is hidden from reviewers
> (OTTER-650). Studies decided before it was hidden still carry `CODE-REJECTED`, so the badge stays
> rather than letting those rows fall to the draft fallback.

---

## Job status transitions

Every write to `jobStatusChange`, and every new `studyJob`, goes through
`src/database/job-status-writer.ts` (OTTER-973). The app calls it through `transitionJob` in
`src/server/job-transitions.ts`; seeds, `bin/` scripts and test fixtures call `writeJobStatus` and
`openStudyJob` directly with the `qa` actor. The ESLint rule `custom/noJobStatusWrites`
(`tests/no-job-status-writes.mjs`) fails the build for any other write.

The writer locks the study row, then the job row, reads the job's current status from
`studyJob.currentStatus`, checks the transition table, and writes the row with `clock_timestamp()`.
`now()` is fixed for a whole transaction, so two writes in one transaction would tie;
`clock_timestamp()` keeps rows in write order. In the same transaction it sets the job columns from
the table's row: a `move` sets `currentStatus` and `statusChangedAt`, and a `move` on a row marked
`roundIncrement` (a resubmission after a change request) adds 1 to `round`. `openStudyJob` numbers a
new job from the stored round of the study's latest job (highest `round`, then id), plus 1 when that
job is decided (`FILES-APPROVED` or `FILES-REJECTED`). The transition table is the only rule for the
columns of every job the app writes.

Migration `1793742916584` filled the columns by replaying each job's log (`backfillReplay`, which
orders rows that tie by lifecycle rank and alternates tied submissions and change requests). It keeps
its own copy of the rule, as the rule stood when the migration ran, and that copy is never edited.
The migration also installed two triggers with the same copy for app code older than the columns.
Migration `1793904779051` dropped them: a deploy swaps the code before it migrates, so no older code
writes against the columns, and the writer is their only owner. A rollback across these migrations is
not supported; `backfillStudyJobState` rebuilds the columns from the log if one happens anyway. The
writer still sets the `app.job_writer` flag around its inserts, so the triggers skip its rows in the
deploy window before `1793904779051` runs. Readers stay set-based, as described above.

**Actors.** `researcher` and `reviewer` (actions), `enclave` (`/api/job/[jobId]` and its results
route), `service` (the `semgrep-scan` job and the scanner and containerizer webhooks), `system` (the
job opened by the app and `SIMULATE_CODE_BUILD`), and `qa` (the QA API, seeds, scripts and fixtures).

**Effects.** A `move` row changes the job's current status. A `log` row is kept as history and leaves
the status where it was, so a late or out-of-order report never moves a job backward. The effect
depends only on the pair of statuses, never on the actor, so the backfill's replay of the log gives
the same status as the writes did.

Rules applied before the table, in this order:

1. **Round closed.** After `FILES-APPROVED` or `FILES-REJECTED`, every write except
   `RESULTS-VIEWED` is refused (`qa` excepted), a repeat of the decision included.
2. **Machine repeat.** A write of the current status is a no-op for `enclave`, `service` and
   `system`, which re-send statuses.
3. **Person repeat.** A write of the current status from `researcher` or `reviewer` is refused, so
   the action rolls back the comments and keys it wrote first.
4. **Log no-op.** A `log` write is skipped when the job's newest row already has that status.
   `RESULTS-VIEWED` is skipped when the job has one anywhere.
5. **Table and actor.** A pair the table does not list, or a listed pair from an actor it does not
   name, is refused.

"Stage" means `JOB-PACKAGING`, `JOB-READY`, `JOB-PROVISIONING`, `JOB-RUNNING`, in that order.

| To                                        | From                                                                              | Effect                       | Actors           |
| ----------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------- | ---------------- |
| `INITIATED`                               | none (new job, `openStudyJob`)                                                    | move                         | system, qa       |
| `CODE-SUBMITTED`                          | `INITIATED`                                                                       | move                         | researcher       |
| `CODE-SUBMITTED`                          | `CODE-CHANGES-REQUESTED` (next code round, same job)                              | move                         | researcher       |
| `CODE-SCANNED`                            | `CODE-SUBMITTED`                                                                  | move                         | service, system  |
| `CODE-SCANNED`                            | `CODE-CHANGES-REQUESTED`, `CODE-APPROVED`, a stage, `JOB-ERRORED`, `RUN-COMPLETE` | log                          | service, system  |
| `JOB-ERRORED`                             | `CODE-SUBMITTED`, `CODE-SCANNED`                                                  | move                         | service          |
| `JOB-ERRORED`                             | `CODE-CHANGES-REQUESTED`                                                          | log                          | service          |
| `CODE-APPROVED`, `CODE-CHANGES-REQUESTED` | `CODE-SUBMITTED`, `CODE-SCANNED`, `JOB-ERRORED`                                   | move                         | reviewer         |
| `JOB-PACKAGING`                           | `CODE-APPROVED`                                                                   | move                         | service          |
| `JOB-READY`                               | `CODE-APPROVED`                                                                   | move                         | service, system  |
| `JOB-READY`                               | `JOB-PACKAGING`                                                                   | move                         | service          |
| `JOB-PROVISIONING`                        | `JOB-READY`                                                                       | move                         | enclave          |
| `JOB-RUNNING`                             | `JOB-READY`, `JOB-PROVISIONING`                                                   | move                         | enclave          |
| `JOB-ERRORED`                             | `CODE-APPROVED`, a stage                                                          | move                         | service, enclave |
| a stage                                   | a later stage, `JOB-ERRORED`, `RUN-COMPLETE`                                      | log                          | service, enclave |
| `RUN-COMPLETE`                            | `JOB-READY`, `JOB-PROVISIONING`, `JOB-RUNNING`, `JOB-ERRORED`                     | move                         | enclave          |
| `FILES-APPROVED`, `FILES-REJECTED`        | `RUN-COMPLETE`, `JOB-ERRORED`                                                     | move                         | reviewer         |
| `RESULTS-VIEWED`                          | `FILES-APPROVED`, `FILES-REJECTED`                                                | log                          | researcher       |
| any                                       | any                                                                               | the listed effect, else move | qa               |

`qa` may write any pair, repeats included; `CODE-REJECTED` has no other writer. A replay treats an
unlisted pair as a move, the same as a `qa` write, so the writes and the replay agree. One exception
(`replayEffect`): after `FILES-APPROVED` or `FILES-REJECTED`, an unlisted pair is a log unless it
writes the other decision, so a late report that older app versions appended cannot reopen the round.

**Refusals.** A refused write throws `JobTransitionRefusedError`, an `ActionFailure`, and writes
nothing; the action's transaction rolls back. The enclave routes answer 409. Their existing early
answers come first: `PUT /api/job/[jobId]` still answers 422 once `RUN-COMPLETE` exists, and
known-stale deliveries still answer 200. The scan and containerizer webhooks answer 200 to a
refusal, as a retry would only be refused again.

**Observe mode.** The enclave and the services deploy separately from this app. While
`OBSERVE_MACHINE_ACTOR_PAIRS` is true, a pair the table refuses for `enclave` or `service` is logged
as a warning and still written, with the effect a replay would give it. The round-closed rule still
applies to them. Setting the flag to false enforces the table for them too.

**Email.** A move into `JOB-ERRORED` by any actor but `qa` emails the Data Partner after the commit.
A repeat or a `log` row sends nothing, so a results delivery that follows the runner's own
`JOB-ERRORED` does not email twice.

---

## What `study.status` means

`study.status` holds the proposal decision only: `DRAFT`, `PENDING-REVIEW`, `APPROVED`,
`CHANGE-REQUESTED`, `REJECTED` (and `ARCHIVED`, which nothing in the app writes). Code and results
rounds live on the job: `studyJob.currentStatus` and `studyJob.round`, with the log for history. A code
decision or a resubmission does not touch `study.status`, so the screens read the proposal decision
from `study.status` alone (`proposalReviewDecision`). Older app versions flipped the status back to
`PENDING-REVIEW` on a code resubmit; migration `1780300000000` moved those rows to `APPROVED`
(OTTER-621). Migration `1793742918582` stores the decision for any other `PENDING-REVIEW` row that
still had only `approvedAt` or `rejectedAt` (OTTER-973). `DRAFT` and `ARCHIVED` rows keep their status.

---

## Job round semantics

- A round **closes** only on `FILES-APPROVED` / `FILES-REJECTED`.
- A `CODE-CHANGES-REQUESTED` resubmit **reuses the same job** (the round is still open).
- `CODE-SUBMITTED` is **append-only per round**.
- `studyJob.round` is the code round the job carries. `openStudyJob` gives a new job the round of the
  study's latest job, plus 1 after an outputs decision, and a resubmission after a change request
  adds 1 (`roundIncrement` in the transition table). The migration backfilled existing jobs with the
  same numbers by counting the `CODE-CHANGES-REQUESTED`, `FILES-APPROVED` and `FILES-REJECTED` rows
  on earlier jobs plus the job's own resubmissions.
- The user-facing submission **version** is the `round` of the job that carries the code, so a
  change request does not relabel the code it was made on as the next version.

---

## Role dimension

Both roles are implemented. The resolvers take a `role` (`'researcher' | 'reviewer'`); `resolveScreen`
picks the matching rule table, and the pill resolver already branches on role. The
**projection is shared and role-agnostic** — the reviewer flow reads the same `StudyState` facts and
inherits all the order-independence guarantees for free (`reviewerAgreementsAcked` is the exception:
it is still projected but, since OTTER-727, read by no rule). Adding the reviewer flow was adding a rule table + adapters, not
re-architecting — exactly as the design intended.

### Reviewer routing (`/review`)

`/review` is pure state-machine dispatch, mirroring `/view`. The legacy `?from=`-keyed cascade and
**all** reviewer `?from=` values (`initial-request`, `code-review`, `agreements`,
`agreements-proceed`, `previous`) are gone. Notable pieces:

- **Shared guard** (`review/reviewer-page-guard.tsx`): both reviewer entry points run the same
  access preamble (session/org → study → lab-org redirect to `/view` → `isSubmittedStudy` →
  enclave-only), so a non-reviewer hitting either URL directly is handled identically.
- **Researcher guard** (`researcher-page-guard.tsx`, OTTER-768): the mirror for `/submitted`,
  `/view`, `/view/code`, `/code`, `/resubmit` and `/edit`. A member of the submitting org or an SI
  admin passes; a reviewer of the study is redirected to `/review`. `view Study` alone is not enough,
  because the Data Partner holds it for every submitted study.
- **Agreements gate — hidden (OTTER-727)**: the old redirect-to-`/agreements` became the
  `reviewer-agreements` screen, and is now hidden entirely. Its rule is gone from the reviewer table
  (see the OTTER-727 note above), and both `/agreements/reviewer` and `/agreements/researcher`
  redirect onward (to `/review` and the code step respectively) so stale bookmarks and history entries
  can't reach the placeholder or write an ack. Nothing links to either route. The screen component,
  the shared `agreements-page.tsx`, both `Routes.*Agreements` definitions, `ackAgreementsAction` and
  the two `*_agreements_acked_at` columns are all retained for a future revival; the ack facts are
  still projected onto `StudyState` but no screen rule reads them. This gate read
  `study.reviewerAgreementsAckedAt`, and was already slated to go when study-level-agreement
  acknowledgement ships on `legal_document` (SHRMP-273) — two agreement gates on one study would
  disagree. Hiding it now means that landing does not have to remove a live gate.
- **Dedicated proposal route** (`/review/proposal`, `studyReviewProposal`): backs the "View approved
  initial request" link. It always shows the **decided** initial request regardless of code stage,
  and **falls through** to the canonical `/review` screen (e.g. editable proposal review) when the
  proposal isn't decided yet — so it never renders a blank page.

---

## File map

| File                                   | Responsibility                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `state.types.ts`                       | `RawStudyState`, `StudyState`, `DashboardState`, `StudyRole`                                                |
| `state.ts`                             | `projectStudyState` (incl. `executionStage`, `resultsViewed`) + priority constants                          |
| `screens.ts`                           | `ScreenId` (researcher + `reviewer-*`), `ScreenDescriptor`, `DashboardAction`                               |
| `screen-rules.ts`                      | `Rule`, `RuleEntry<Id>`, `firstMatch` (shared by every table), plus `Screen*` aliases                       |
| `researcher-screen-rules.ts`           | `RESEARCHER_SCREEN_RULES` (researcher table)                                                                |
| `reviewer-screen-rules.ts`             | `REVIEWER_SCREEN_RULES` (reviewer table)                                                                    |
| `researcher-pill-rules.ts`             | `RESEARCHER_PILL_RULES` (researcher pill table)                                                             |
| `reviewer-pill-rules.ts`               | `REVIEWER_PILL_RULES` (reviewer pill table)                                                                 |
| `dashboard-rules.ts`                   | `DASHBOARD_RULES` table                                                                                     |
| `resolve.ts`                           | `resolveScreen` (role-keyed), `resolveDashboardAction`                                                      |
| `pill.ts`                              | `PillRuleEntry`, `resolvePillId`, `resolvePillStatus`, `resolveRowHighlight`                                |
| `lib/status-labels.ts`                 | `PillId`, `PILL_PRESENTATION`: every badge's label, tooltip and color                                       |
| `actions/study-job.actions.ts`         | `markOutputsDecisionViewedAction` writes the `RESULTS-VIEWED` row                                           |
| `lib/job-status-rules.ts`              | statuses, actors, `JOB_TRANSITIONS`, `decideJobTransition`, `replayEffect` (no imports)                     |
| `database/job-status-writer.ts`        | `writeJobStatus`, `openStudyJob`: the only writes to the status log                                         |
| `server/job-transitions.ts`            | `transitionJob`, the app's entry to the writer (logging, `JOB-ERRORED` email)                               |
| `nav.ts`                               | `RESEARCHER_STEP_NAV`, `REVIEWER_STEP_NAV`, `resolveStepNav`, `resolveReviewerStepNav`, `codeSubmissionNav` |
| `nav.ts`                               | `codeResubmissionNav` (`/resubmit`, OTTER-837)                                                              |
| `components/study/step-navigation.tsx` | `StepNavigation` — lays out a `StepNav` (+ optional form-owned action)                                      |
| `index.ts`                             | public barrel                                                                                               |
| `server/db/study-state-query.ts`       | `rawStudyStateForStudy` — the single fetch                                                                  |
| `_screens/registry.ts`                 | `SCREEN_COMPONENTS` id → component map (both roles)                                                         |
| `_screens/render-screen.tsx`           | `renderStudyScreen` — shared `/view` + `/review` dispatch                                                   |
| `_screens/reviewer-*-screen.tsx`       | six reviewer adapters over existing reviewer views                                                          |
| `review/reviewer-page-guard.tsx`       | shared reviewer access preamble                                                                             |
| `researcher-page-guard.tsx`            | shared researcher persona check (OTTER-768)                                                                 |
| `lib/review-decision.ts`               | status/`CODE-*` → `ReviewDecision` fallback maps                                                            |

Tests sit next to each module; `state.shuffle.test.ts` and `consistency.test.ts` enforce the
order-independence and cross-resolver-agreement invariants (the latter covers both roles).
