# Checking a test failure

Run `node .agents/skills/verify/flare.mjs test` from the repository root.
It prepares the PostgreSQL databases and runs the Bun-only tests under Bun.
Pass a test file to repeat just that file.

Look for `Once more without the rest` in the output. The runner retries
failed files with two workers. Record the first failure even when the retry
passes. CI runs the suite once.
