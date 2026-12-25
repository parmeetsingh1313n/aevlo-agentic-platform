# Task 1 report: Shared sample catalog, draft state and provider

## Status

Implemented Task 1 using the existing `node:test` and TypeScript loader. Only the four Task 1 files and this requested report were added; no persistence, dependency, workspace, backend, auth, page, or landing UI changes were made.

## Implementation

- Added the typed shared sample catalog with exactly the public IDs `morning` and `weekly`, catalog content, and independent initial editable drafts.
- Added the pure immutable reducer for sample selection and partial draft updates. Edits to one sample leave the other unchanged, clone supplied day arrays, preserve edits through switching, and return the same state on reselect.
- Added the client React context provider and `useLandingSample()` hook, with stable callbacks and a clear error outside the provider.
- Added 10 focused catalog/reducer tests covering defaults, independent updates, switching/restoration, immutable state and input arrays, empty draft values, and reselect.

## Verification

- RED: `node --test tests/landing-samples.test.mjs` failed before implementation because `landing-samples.ts` was missing, as expected.
- GREEN/final focused run: `node --test tests/landing-samples.test.mjs` — 10 passed, 0 failed.
- Focused ESLint on all four Task 1 files — passed.
- `npm run typecheck -- --incremental false` — passed.
- Real React server-render smoke check — passed for initial provider value and the outside-provider hook error.
- Full suite: `npm test` — 1,565 passed, 1 failed, 16 skipped. The failure was `tests/worker-container-smoke.test.mjs:172`, `cleanup catches creation after a timed-out run beyond three empty inspections` (asserted `emptyInspections >= 3`). This is outside Task 1; rerunning `node --test tests/worker-container-smoke.test.mjs` in isolation passed 32/32.
- `git diff --check` — passed.

## Concerns

The complete test suite has one unrelated timing-sensitive failure under the full parallel run; the same test file passes in isolation. No Task 1 test or type/lint check failed.
