# Sentry triage

New Production issues in the Sentry project `management-app` are triaged within one business day.

Triage means one of these:

- **Fix**: assign an owner and link a Jira card.
- **Archive**: the event is expected or harmless. Write the reason in a comment on the issue.
- **Resolve**: the fix is merged.

If an event is expected, prefer a code change that stops sending it over an archive.

## Releases

Every event has `release` set to the first 7 characters of the deployed commit sha. `/api/health` shows the sha and the tag of a running environment. To list the open issues that first appeared in a build:

`is:unresolved firstRelease:<sha>`

A new issue in a release candidate blocks its scheduled promotion until someone resolves it, archives it, or confirms that the candidate did not cause it.
