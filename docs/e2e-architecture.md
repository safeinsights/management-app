# End-to-end test architecture

The hermetic Playwright suite (`pnpm test:e2e`, `playwright.config.ts`, `tests/*.spec.ts`) proves the
management app works on the happy path. It runs on every PR (GitHub Actions `e2e`) and locally against
a local build with the Clerk fake, SeaweedFS for S3, simulated CodeBuild and in-process jobs.

The page flows under `tests/flows/` and the HTTP clients under `tests/api/` take their environment as
arguments, so a suite against a deployed environment can share them.

## Layout

```
tests/
  flows/        page-flow helpers: plain async functions taking `page`
                (no database, no process.env, no child_process; eslint enforces the zone)
  api/          HTTP clients on Playwright's `request`: the enclave job API (RS256 JWT + si-encryption),
                the CodeBuild webhooks, the QA API
  e2e.seed.ts   database seeds for the hermetic tier only
  e2e.helpers.ts, common.helpers.ts, global.setup.ts   hermetic fixtures, constants, storage states
  *.spec.ts     hermetic specs (one live-driven test per UI surface)
bin/app-test, bin/ci-server, bin/test-e2e-up    the hermetic harness
```

## Rules

- `retries: 0`. A test that passes only on retry is a bug; the fix is the right wait, never a retry.
- No inline timeouts and no `waitForTimeout`: the constants live in `tests/common.helpers.ts`.
- Every study a test creates carries a unique title (`studyFeatures.uniqueTitle`).
- One UI surface is driven live by exactly one test; a seeded or API-driven state is used elsewhere.
- Global legal documents are never published inside a spec; the `legal` role belongs to one spec.
- Locators are roles and labels; `data-testid` only where the hermetic specs already use one.
- A run drives one desktop browser (`E2E_BROWSER`, default `chromium`). PR checks
  and `./bin/docker-e2e` run Chromium; `.github/workflows/e2e-browsers.yml` runs Firefox and WebKit
  nightly, one run each. Browsers do not share a run because they would race on global state (Terms
  of Service drafts, the `legal` user's acknowledgement), which global setup reseeds per run.
  A browser difference is handled in a flow helper (`pressTab` for Safari's Tab order), not with a
  per-browser skip, unless Playwright itself cannot do the step there.

## How it runs

`pnpm test:e2e:up` brings up Postgres and SeaweedFS, migrates the test database and runs the suite;
`playwright.config.ts` builds and serves the app itself (`bin/app-test`). The Clerk fake
(`src/lib/clerk-fake`) turns the `__e2e_role` cookie into a session, so every role is a storage-state
file written by `tests/global.setup.ts`. `SIMULATE_CODE_BUILD` keeps approvals off AWS, and the
webhook specs sign with `CODEBUILD_WEBHOOK_SECRET`. The enclave side of the job API is exercised
in-process (`tests/api/enclave-client.ts` signs with `tests/support/private_key.pem`, which every
fixture user also holds as their public key, so the decrypt flows work on both sides).

Not yet covered here: the collaborative editor itself. The default run sets `SINGLE_USER_EDITING`,
so the editor service never starts. Running `services/editor` locally against the Clerk fake needs
the service to accept a fake token when `E2E_FAKE_CLERK` is set, which is a product change
awaiting a decision.
