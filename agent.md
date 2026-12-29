# Repository guide

## Source and build

- Application and shared game source lives in `src/` as ES modules (JavaScript).
- `npm start` runs `tools/serve.js` (static server). `npm run sandbox` is an alias.
- Browser pages load `src/client/*.js` directly. Tests and the Worker also consume `src/`, so no build step is required for development.
- `tools/` contains Node test and CLI scripts. They are JavaScript modules, not part of the `src/` typecheck.
- `worker/` contains the Cloudflare Worker entry and Durable Object wrapper. Shared game and relay logic stays in `src/shared/`.
- Game rules live in packs under `src/shared/packs/`. The engine reads only through `rulesFor(state)` / `packFor(state)`; packs own data and rule hooks.

## Type checking

- `jsconfig.json` enables `checkJs` and `allowJs` for `src/`, so editors and `tsc --noEmit -p jsconfig.json` provide type feedback without a build step.
- JSDoc annotations on packs and their direct dependencies (`src/shared/packs/*`, `src/shared/hex.js`, `src/shared/rng.js`, `src/shared/hash.js`, `src/shared/rules/helpers.js`, `src/shared/events.js`, `src/shared/minigames.js`, `src/shared/tiles.js`) document public APIs.
- Add `// @ts-check` only where a file needs stricter local checks; the jsconfig covers the rest.

## Checks

- `npm test` runs baseline, packs, sim, net, relay, rtc and bench suites.
- `npm run test:packs` validates pack registration and hashing.
- `npm run test:rules` runs the seeded simulation suite.
- `npm run test:ui` runs the browser smoke tests.
- Optional checks: `npm run test:worker`, `npm run test:webrtc`.

## Maintenance

- Avoid adding generated files to `src/`, `tools/`, or `worker/`; generated output belongs in ignored `dist/`.
- Before removing a module, search the full repository for imports and references.
- Keep README and `docs/` paths aligned with the `src/` layout.
- When adding a pack, follow `REFACTORING_PACKS.md`: export `{ data, rules }`, register via `registerPack`, and ensure `rulesVersion` is included in the digest.