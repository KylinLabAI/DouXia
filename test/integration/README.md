# Integration suite

Discovery map for database/IPC integration tests. Native homes:
`douxia-app/tests/database.test.ts`, `douxia-app/tests/cli.test.ts`,
`douxia-app/tests/ipc-test-runner.cjs` and the `lianxia-*` wiring tests.

## Runner entry

- `npm run test:db` — native DB gate; `python3 scripts/build.py test` — drives `npm run test:ipc`.
