# Unit suite

Discovery map for isolated app unit tests. Native home: `douxia-app/tests/*.test.ts`
(excluding `*.e2e.spec.ts`).

## Runner entry

- `python3 scripts/build.py test` — drives `npm run test:unit` through the single build entry.
- `python3 -m unittest discover -s test/unit -p 'test_*.py'` — Python tests for the `scripts/build.py` dev orchestration gate.
