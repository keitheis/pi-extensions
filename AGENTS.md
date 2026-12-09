# Agent notes

- One extension per directory under `packages/`, each independently publishable to npm.
- Each package: `package.json` (with `pi-package` keyword and `pi.extensions` → `./src/index.ts`), `README.md`, `LICENSE`, `CHANGELOG.md`, `src/index.ts`.
- Pi packages (`@earendil-works/*`) are `peerDependencies`, never bundled.
- When adding a package, also add its entrypoint to root `package.json` `pi.extensions` and a row in the root README table.
- Run `npm run check` before committing.
