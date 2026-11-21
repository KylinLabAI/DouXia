# E2E suite

Discovery map for Playwright E2E cases. Native home:
`douxia-app/tests/*.e2e.spec.ts` and `douxia-app/tests/e2e.spec.ts`.

## Runner entry

- `python3 scripts/build.py test` — drives `npm run test:e2e` through the same
  entry used by CI.
