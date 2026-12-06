# config/

Mounted read-only into BDS at `/data/config`.

- `default/permissions.json` — modules the Script API may import (`server-net` and `server-admin` are required).
- `<script-module-uuid>/` with `permissions.json`, `variables.json` and `secrets.json` — read by the
  add-on through `@minecraft/server-admin`. The folder name MUST equal the **script module** uuid
  (`modules[].uuid`, NOT `header.uuid`) in the behavior pack's `manifest.json` (verified on BDS 1.26.66).
  A per-pack `permissions.json` is required there: it replaces `default/permissions.json` for that pack.

Reserved UUIDs for the add-on manifest (use these when writing `manifest.json`):

| Use | UUID |
|---|---|
| Behavior pack `header.uuid` | `d6c8c2c4-e777-43be-be74-e57147807b31` |
| Behavior pack script module `uuid` (= config folder name) | `04719941-8eb7-4c53-a527-1bc3b6eb7c07` |
| Resource pack `header.uuid` | `a07fec36-58ff-448e-aee3-8532ce128fdf` |
| Resource pack module `uuid` | `bc6803d1-50c8-4842-aa0d-7daed6d197cd` |

Setup on the server: `cp secrets.example.json secrets.json` and set `bridgeToken` to the same
value as `BRIDGE_ADDON_TOKEN` in `.env`. `secrets.json` is git-ignored.
