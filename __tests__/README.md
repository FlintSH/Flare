# Checking a test failure

Run `node .agents/skills/verify/flare.mjs test` from the repository root.
It prepares the PostgreSQL databases and runs the Bun-only tests under Bun.
Pass a test file to repeat just that file.

Look for `Once more without the rest` in the output. The runner retries
failed files with two workers. Record the first failure even when the retry
passes. CI runs the suite once.

## Good tests

These cases caught mistakes during development or exposed a timing race. Keep the behavior they check
when changing the fixtures or combining tests.

| Test                                                                       | What failed                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Timeline buckets](files/timeline-database.test.ts)                        | [Two files counted in November](https://github.com/FlintSH/Flare/actions/runs/51643662017) even though the first fell before the range returned for November. The Havana fixture checks the repeated midnight against the file listing. |
| [SPA preloads](server/spa-performance.test.ts)                             | [The dashboard lost its entry script](https://github.com/FlintSH/Flare/actions/runs/50699138083). The dashboard, login and share page need different chunks.                                                                            |
| [Archive names](archives/codec.test.ts)                                    | A local run decoded an unflagged UTF-8 ZIP name as `Pr├⌐sentation` instead of `Présentation`.                                                                                                                                           |
| [Request body limits](auth/handler-and-client.test.ts)                     | A local run returned a redirect or a CSRF error for an oversized body. The credentials and session routes must stop reading and answer `413`.                                                                                           |
| [Router refresh](client/router-visits.test.ts)                             | [The refreshed page appeared before the check for unsaved edits](https://github.com/FlintSH/Flare/actions/runs/51569028446). Hold the reply until the test has checked the old page, then check the draft again after the reply.        |
| [Session-only routes](security/access-matrix/account-admin-routes.test.ts) | A local run returned `200` where a browser session was required and the route should have returned `401`.                                                                                                                               |
| [Token scopes](security/access-matrix/token-scopes.test.ts)                | A local run allowed a request that should have returned `403`. The table checks every named-token route.                                                                                                                                |
| [Busy account](customization/database.test.ts)                             | A local run rejected uploads after they waited five seconds for the account lock. Keep the wait long enough to cross that boundary.                                                                                                     |
| [File types](files/file-kind.test.ts)                                      | A local run displayed `MSWORD` for a Word document.                                                                                                                                                                                     |
