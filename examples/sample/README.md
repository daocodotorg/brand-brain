# Sample module

This module adds a React page and a single read-only MCP tool, `sample_summary`. The host passes a brand name from an authorized session. The tool takes an empty object and returns a text summary. The example uses synthetic data and runs without a running Brain, external services or credentials.

## Run the example

Use Node.js 22.24.0 and Bun 1.3.14. From the module repository root, run these commands.

```sh
cd packages/module
bun install --frozen-lockfile --ignore-scripts
bun run check
```

The install may need network access. The checks run locally, including the React render and an in-memory Convex query. To repeat just the tests, run `bun run test`. Use `npm pack --dry-run --ignore-scripts` to inspect the TypeScript package a host would bundle.

## Change the module

- [module.json](packages/module/module.json) declares the route, UI entry point, version, capabilities and MCP tool. The tool name should stay unique across the host.
- [The page](packages/module/src/web/Sample.tsx) calls the declared tool through the host's `run` callback. It accepts a string or a result with a `text` field.
- [The handler](packages/module/src/tools.ts) implements the declared operation. The host is responsible for checking the active installation, caller and `brand.read` grant before it supplies the context.
- [The internal Convex query](packages/module/convex/summary.ts) demonstrates a server-side adapter with validated arguments and return value. The host can also call the synchronous handler directly.
- [The tests](packages/module/tests/module.test.ts) exercise the contract. Keep caller input separate from host-supplied context when adding operations.

## Connect CI and a host

Enable GitHub Actions and grant the Blacksmith GitHub App access to this repository. The [checks workflow](.github/workflows/checks.yml) uses a four-core Ubuntu runner for trusted builds. Fork builds and Dependabot use GitHub-hosted runners. Require the checks job on the default branch. CI needs no deployment credentials.

Every build packs the tested module offline. In a private repository, a successful push to `main` also saves the archive and SHA-256 checksum as a GitHub Actions artifact for 30 days. The artifact name includes the commit and run attempt. Bump the version in both `module.json` and `package.json` when changing package contents.

For release, review the module source and dependencies, pin the passing commit and have the host owner explicitly register it. The host should approve each route and operation, reject unexpected arguments and allow only the capabilities needed for that installation. Treat backend handlers and UI code as trusted application code. Keep service credentials in the host's secret store. To roll back, restore the previous reviewed commit and rerun the host checks.

Standalone Brain has no module loader. This project neither installs itself nor deploys any services.
