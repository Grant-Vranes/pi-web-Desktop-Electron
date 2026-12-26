# Desktop packaging

Notes on turning Pi Web into installable desktop packages (`npm run desktop:dist`, electron-builder; targets dmg/nsis/AppImage/deb).

Files: `package.json` (`build` block), `desktop/main.cjs`, `desktop/runtime-helpers.cjs`, `bin/pi-web.js`, `bin/rotate-preview-secrets.js`, `.github/workflows/build-desktop.yml`.

## The server must live as real files: `"asar": false`

The desktop shell launches the Next.js server as a plain Node subprocess chain:

1. `desktop/main.cjs` spawns `process.execPath` (the Electron binary) with `ELECTRON_RUN_AS_NODE=1` to run `bin/pi-web.js` (see `startPiWebServer`).
2. `bin/pi-web.js` `startServer()` spawns node again with `cwd` set to the app package dir, running `next start`.

Neither step can work against an asar archive:

- Run-as-Node disables Electron's asar fs patch, so `node_modules/next/...` inside the archive is unreadable by the subprocess.
- `spawn(..., { cwd: <app.asar> })` fails at the OS level with `ENOTDIR`, because the cwd is a file, not a directory. This was the crash in packaged builds (spawn ENOTDIR from `bin/pi-web.js`).

Unpacking piecemeal (`asarUnpack`) is not a fix: the server runtime is effectively the whole app (`.next`, `public`, `package.json`, `next.config.ts`, all production `node_modules`). `package.json` therefore pins `"asar": false` so electron-builder installs the app as a plain `resources/app` directory. Do not re-enable asar without redesigning the server launch chain.

## Preview-secret rotation is best-effort on read-only installs

`bin/rotate-preview-secrets.js` rewrites the `.next` preview secrets at startup so the published `previewModeId` cannot bypass `proxy.ts` via the `x-prerender-revalidate` header. It warns instead of failing when the install directory is not writable — which is always the case for an AppImage (read-only squashfs mount) and for a deb installed under `/opt` (root-owned). That warning at startup is expected for those targets; a local dev checkout or a user-writable install rotates successfully.
