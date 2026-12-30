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

## The dock icon: window class must match the .desktop entry

The deb's .desktop entry reads `Icon=pi-web` from `/usr/share/icons/hicolor/.../apps/pi-web.png`, but a dock only shows it while the running window's X11 WM_CLASS / Wayland app_id resolves to the `pi-web.desktop` entry. Two things pin that id, and both are needed:

- **`app.setName("pi-web")` in `desktop/main.cjs`** (Linux only): Electron derives the X11 WM_CLASS from `app.name`, which defaults to the package.json name ("@agegr/pi-web") and matches no entry — measured on the running window, this was the whole reason the dock stayed iconless. `--class` is *not* honored by current Electron; `setName` is. `userData` follows `app.name`, so `main.cjs` captures `app.getPath("userData")` first and pins it back with `setPath`, keeping the data where `@agegr/pi-web` put it.
- **`"desktopName": "pi-web.desktop"` + `build.linux.syncDesktopName: true` in `package.json`**: aligns the Wayland app_id (per electron-builder, Electron derives it from `desktopName`) and makes the deb install the entry as `pi-web.desktop` with `StartupWMClass=pi-web`, so both X11 and native-Wayland windows land on the same entry.

## Preview-secret rotation needs a writable `.next`: read-only installs stage a user runtime copy

`bin/rotate-preview-secrets.js` rewrites the `.next` preview secrets at startup so the published `previewModeId` cannot bypass `proxy.ts` via the `x-prerender-revalidate` header. The rewrite must succeed on every launch (fail closed), but packaged installs are often read-only for the running user: a deb under `/opt` is root-owned, an AppImage mounts a read-only squashfs, and a macOS drag-install lands in the root-owned `/Applications`.

`bin/writable-runtime.js` (`ensureWritableRuntime`, called from `bin/pi-web.js` `startServer`) resolves this. When the install's `.next` is writable, Next runs in place as before. When it is not, the launcher stages a per-user runtime tree under the platform data dir (`~/.local/share/pi-web/runtime/<version>` on Linux, `%LOCALAPPDATA%\pi-web\runtime` on Windows, `~/Library/Application Support/pi-web/runtime` on macOS; override with `PI_WEB_RUNTIME_DIR`) and runs Next from there: `.next` is real-copied and made writable (holds the rotated secrets and Next's runtime cache), `node_modules`/`public`/`lib` are linked back to the install (junctions on Windows), and `package.json`/`next.config.*` are copied so the config's own relative reads resolve. The staged tree is keyed by package version and validated by `.next/BUILD_ID`, so a new build restages automatically, and each launch still rotates fresh secrets in the copy. Staging failures fall back to the install dir so the launcher reports the rotation's own precise error.

Note `process.cwd()` inside the server becomes the staged tree on such installs, not the install dir; the server's own defaults (run records, default session cwd) are home-based and unaffected. The one-time stage copies about 44 MB of `.next`; subsequent launches reuse it.

## User-settable Linux dock icon (Settings › General › App icon)

Because a deb install is root-owned, the user's own icon is written where the XDG icon lookup wins without root: `~/.local/share/icons/hicolor/scalable/apps/pi-web.svg` plus one PNG per size (`512…16`) under `~/.local/share/icons/hicolor/<size>x<size>/apps/pi-web.png`, named after the deb's `Icon=` (`linux.executableName`; see `lib/app-icon.ts`). The browser rasterizes the SVG into those PNGs through a canvas (`lib/app-icon-client.ts`): the Next server subprocess has no rasterizer. `app/api/app-icon/route.ts` (GET status, PUT install, DELETE reset; non-Linux answers `supported: false` and the section stays hidden) writes and validates through `lib/app-icon-server.ts` — every size must carry a real PNG signature, the SVG is capped at 1 MiB, and `gtk-update-icon-cache` / `update-desktop-database` run best-effort after each write. The section is `components/AppIconSettings.tsx` in General, before Language. The override only reaches the dock through the `pi-web.desktop` association (see the window-class note above — a window matched to no entry shows a generic icon whatever icon files exist). The dock also keeps the old icon until it re-resolves: unpin/re-pin or re-login — the description under the heading says so.
