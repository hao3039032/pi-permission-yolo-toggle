# pi-permission-yolo-toggle

Session-scoped YOLO toggle for [`@gotgenes/pi-permission-system`](https://github.com/gotgenes/pi-packages) (version 26.x+), implemented purely as an **authorizer chain link** — no package-source patch required.

- `pi --yolo` — start pi with YOLO mode already enabled
- `Ctrl+Alt+Y` or `/yolo` — toggle YOLO mode for the current session only
- YOLO **on**: every permission `ask` is auto-approved (decided by the `yolo-session` authorizer link)
- YOLO **off**: the link `defer`s, handing asks back to the normal dialog flow
- Session-scoped: state is per session file (survives `/new` / `/resume` in-process) and persisted across restarts via `pi.appendEntry`

## Why an authorizer?

The `@gotgenes` fork (v26.x) removed the old `__piPermissionSystem` runtime yolo API
(`getYoloMode` / `setYoloMode` / `toggleYoloMode`). Its yolo lever reads only the
file-backed `yoloMode` config. `registerAuthorizer` gives a clean, opt-in extension
seam that can emulate session-scoped yolo without touching the package.

## Install

In pi's `settings.json` package list (or `pi install`):

```
git:gitlab.pikujs.com/pikujs/pi-permission-yolo-toggle
```

Then **activate the link** in `~/.pi/agent/extensions/pi-permission-system/config.json`:

```jsonc
{
  "authorizerChain": ["yolo-session"]
}
```

Restart pi (extensions are scanned at process start).

> **Note:** if you previously ran this as `~/.pi/agent/extensions/yolo-session-toggle/`,
> remove that local copy to avoid loading a duplicate extension.

## Usage

| Action | Effect |
|---|---|
| `pi --yolo` | Start pi with YOLO enabled for the whole run |
| `Ctrl+Alt+Y` | Toggle YOLO for the current session |
| `/yolo` | Same as above |
| Status bar | `🟢 YOLO ON` / `🔴 YOLO OFF` |

### The `--yolo` flag

The extension registers a CLI flag with pi (`pi.registerFlag`), so `pi --help`
lists it under *Extension CLI Flags*:

```
pi --yolo "fix the failing tests"
```

Launching with `--yolo` force-enables YOLO for every session started in that
process (the initial session, as well as `/new` and `/resume`), and it wins
over any persisted per-session state. Toggling it off mid-session with
`Ctrl+Alt+Y` or `/yolo` still works — it only re-enables on the next session
start.

When YOLO is **on**, `permission_request.approved` entries in the permission review
log show `decidedBy: { kind: "authorizer", name: "yolo-session", verdict: "allow" }`.

## How it works

- Registers an authorizer named `yolo-session` on the `pi.events` `permissions:ready`
  broadcast (not `pi.on` — that is the wrong bus), with `session_start` fallbacks,
  so registration survives `/reload`. The node's service is resolved from the
  **session-keyed** locator (`@gotgenes/pi-permission-system:session-services`,
  v27+), with a fallback to the legacy process-root slot for older installs.
- The link returns `allow` when the current session's yolo state is on, else `defer`
  (reactivating the normal prompt chain).
- Explicit `deny` still denies (matching real yolo-mode semantics).

## Caveats

- The bounded-delegation envelope (ADR 0007 §5) downgrades this link's `allow` to
  `defer` on the `external_directory` and `path` surfaces — asks on those always
  prompt even with yolo on. With a `path: { "*": "allow" }` / `external_directory:
  "allow"` policy those surfaces rarely ask, so in practice it behaves like full yolo.
- Redirect writes (`>`, `>>`) are `ask`s too, so they are auto-approved under YOLO on.
  Treating redirect destinations as writes requires a patch to the permission system's
  intent/extraction layer (see `~/.pi/handoff-redirect-write-patch.md`).

## License

MIT
