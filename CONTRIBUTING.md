# Contributing to glass-controls

Thanks for helping. Small, clear changes are easiest to merge.

## Run it locally

```sh
npm install
npm run serve
```

Then open http://127.0.0.1:8811/examples/. The examples load the built file in `dist/`, so run `npm run build` after you change the source.

## Run the checks

```sh
npm run check
```

This builds, then checks the spring, server safety, the MIT notice, the types and the design rules on every example page in Chromium. `npm run perf` checks frame cost against `scripts/perf-budget.json`.

## What to send

- **Bug:** open a PR with a test or a repro that fails without your fix.
- **New feature:** open an issue first, so we can agree on it before you write code.
- One change per PR.
- Keep the existing code style. No new runtime dependencies.
- Commit the rebuilt `dist/` with your source change.

The WebGL engine comes from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass). Changes to the engine itself may belong upstream there.
