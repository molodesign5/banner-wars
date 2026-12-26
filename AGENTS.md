# Repository guide

## Source and build

- Application and shared game source lives in `src/` as TypeScript.
- Keep `.js` extensions in TypeScript relative imports. TypeScript preserves them in the emitted ES modules under `dist/`.
- `npm run build` emits browser and shared modules to `dist/`. The build currently uses `tsc --noCheck`; use `npm run typecheck` to see the outstanding compiler errors.
- Browser pages load `dist/client/*.js`. Tests and the Worker also consume `dist/`, so build before running an individual test or Worker command. `npm test` builds automatically.
- `tools/` contains Node test and CLI scripts. They are JavaScript modules, not part of the `src/` TypeScript compilation.
- `worker/` contains the Cloudflare Worker entry and Durable Object wrapper. Shared game and relay logic stays in `src/shared/`.

## Checks

- `npm test` runs rules, network, relay, WebRTC and benchmark suites.
- `npm run typecheck` currently fails with known typing errors. Do not describe the project as fully typechecked until it passes.
- Optional checks include `npm run test:worker`, `npm run test:webrtc` and `npm run test:ui`.

## Maintenance

- Avoid adding generated `.d.ts`, `.map`, or compiled files to `src/`, `tools/`, or `worker/`; generated application output belongs in ignored `dist/`.
- Before removing a module, search the full repository for imports and references. `mapGrid.ts`, `roomCore.ts` and `secretbox.ts` were removed because the active implementation is `mapgen.ts`, `room-core.ts` and `seal.ts` respectively.
- Keep README and `docs/` paths aligned with the `.ts` source and emitted `.js` runtime layout.
