# TODO

- [ ] **Re-add `peerDependencies` when moving off `git:` distribution.** Currently omitted (on purpose) because pi installs `git:`-sourced packages via a bare `npm install` in the clone, and npm v7+ auto-installs peer deps into the clone's local `node_modules` (150 packages / ~175MB) — the peers can't resolve from pi's shared prefix because the clone sits outside it. When we switch to the GitLab npm package registry (installed as `npm:@pikujs/pi-permission-yolo-toggle`), the peers WILL resolve from pi's prefix and should be re-declared:
  ```json
  "peerDependencies": {
    "@earendil-works/pi-coding-agent": ">=0.79.0",
    "@earendil-works/pi-tui": ">=0.79.0",
    "@gotgenes/pi-permission-system": ">=26.0.0"
  }
  ```
  Since the extension reads `@gotgenes/pi-permission-system` only through its `Symbol.for` service slot (never an import), the last peer is a documentation/contract declaration, not a runtime requirement.

- [ ] **Scope the package (`@pikujs/pi-permission-yolo-toggle`)** before relying on registry installs — scoped packages resolve cleanly via `@pikujs:registry` in consumer `.npmrc`; unscoped packages require a global `registry` override.

- [ ] Verify the extension still resolves `@earendil-works/pi-tui` (`Key`) and `@earendil-works/pi-coding-agent` (types) at load from the `git:` source — currently resolved by pi's loader from its own prefix.

- [ ] The redirect-write patch (write-intent detection for bash redirect destinations) is designed, not implemented — see `~/.pi/handoff-redirect-write-patch.md`.
