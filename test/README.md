# DouXia test suite map

The top-level `test/` tree is the discovery contract. The app-native case home
(`douxia-app/tests/`) stays authoritative; no case was moved or duplicated.

| Suite | Native case home | Runner entry |
|---|---|---|
| `test/unit/` | `douxia-app/tests/*.test.ts` | `python3 scripts/build.py test` (`npm run test:unit`) |
| `test/integration/` | `douxia-app/tests/database.test.ts`, `cli.test.ts`, `ipc-test-runner.cjs`, `lianxia-*.test.ts` | `npm run test:db` (native DB gate); `python3 scripts/build.py test` (`test:ipc`) |
| `test/e2e/` | `douxia-app/tests/*.e2e.spec.ts`, `e2e.spec.ts` | `python3 scripts/build.py test` (`npm run test:e2e`) |
| `test/performance/` | **omitted**: no load/soak benchmark or performance threshold exists for the Electron app; no performance gate is claimed | — |
| `test/fixtures/` | `douxia-app/tests/fixtures/` | consumed by the app runners |
| `test/tools/` | `douxia-app/tests/*-test-runner.cjs`, `scripts/build.py` | invoked by the entries above |

The performance omission is a written decision, not a CI allowlist. The native
npm runners still discover the same cases in `douxia-app/tests/`.
