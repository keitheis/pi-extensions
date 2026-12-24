# Pi Agent Link

Local storage for Pi agents. Requires Node.js >=26.13.1 with `node:sqlite` and a local filesystem supporting Unix permissions. This initial package provides the storage foundation and CLI help only. It does not yet track sessions or deliver reports.

Install the extension with `pi install npm:@keitheis/pi-pal`. Pi loads TypeScript directly. This does not put the CLI on your PATH. For CLI help use `npm exec --package=@keitheis/pi-pal -- pi-pal --help` or install the package separately with npm.

For Node.js applications, install with `npm install @keitheis/pi-pal` and pass the resolved Pi agent directory for the active profile:

```ts
import { openPal } from "@keitheis/pi-pal";

const pal = await openPal({ profileDir });
pal.close();
```

The optional `backend` field is reserved for future terminal integration and has no effect in this release.

State lives in `pi-pal/state.sqlite` under that directory. Keep it private (directory 0700, files 0600). A missing SQLite module disables the extension with a warning. Explicit opens reject with a code: SQLITE_UNAVAILABLE, STORAGE, BUSY or SCHEMA. Do not delete or reset a database after an error. Stop all writers and make a consistent SQLite backup before any incompatible upgrade; this release only initializes empty storage.
