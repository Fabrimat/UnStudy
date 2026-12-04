# Security policy

Summarize handles logins, user uploads and prepaid credits, so security reports are welcome.

Please **do not open a public issue** for a vulnerability. Report it privately through GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository, with steps to reproduce and the impact you see. You will get an answer as soon as possible.

Only the latest version on `main` is supported.

## Support access

Admins can sign in as a user ("Sign in as this user" on the admin user page) to see the app exactly as that user does.

- A support session lasts at most 30 minutes. It rides on a second httpOnly cookie that only works together with the
  admin's own session: logging the admin out, demoting them or a session cookie from anyone else ends it. The cookie
  has no expiry of its own; the server decides when the session is over and then refuses it (and the page reloads
  into the admin console), so an expired support session never silently turns back into the admin's identity.
  Account deletion of either side ends it too. Support sessions are never deleted, so the audit log always points at them.
  The admin's session itself is never replaced, and no new session is ever created from a support session.
- Admins cannot be impersonated, nested support sessions are refused and every admin page answers 404 meanwhile.
- Reads are allowed. Writes are denied by default and only ordinary account actions are opened up (documents,
  summaries, methods, preferences). Deleting the account, accepting legal terms, payments and anything about how the
  user signs in are always refused.
- Every start, end, allowed change, refused attempt and every opened or downloaded summary is written to an
  append-only audit log (who, which user, method, path and status, never request bodies), which admins can read under
  Admin > Audit log. The audit row is written before the change or read runs: if it cannot be written, the request
  fails and nothing happens. Ordinary page views (lists, dashboards, job status) are not logged.
- A summary started during support access is charged to the user as if they had started it, and is marked as started
  by support. A live progress stream closes as soon as the support session ends.
- The user gets no email about support access itself. Ordinary emails about their jobs still go out, including for
  jobs started during support access (for example the email about a failed summary).
