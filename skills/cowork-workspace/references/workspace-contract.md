# Cowork Workspace Contract Reference

## 1. Mount Permission Matrix (`navis-fsguard`)

| Mode | Read / List | Create / Edit | Delete / Unlink / Rmdir | Typical Use Case |
| --- | --- | --- | --- | --- |
| `ro` | Allowed | `EROFS` / `EACCES` | `EROFS` / `EACCES` | Inspecting repos, log archives, kubeconfigs |
| `rw` | Allowed | Allowed | `EACCES` + `fs_delete_blocked` event | Drafting patches, adding docs/configs safely |
| `rwd` | Allowed | Allowed | Allowed (user-approved) | Cleanup, refactoring, file renames/removals |
| `off` | Not mounted | Not mounted | Not mounted | Temporarily detached folder |

## 2. Default `hidefs` Masked Patterns

`navis-fsguard` masks matching entries inside mounted host directories by default:
- `.env`, `.env.*`
- `*.pem`, `*.key`, `*.p12`, `*.pfx`
- `id_rsa`, `id_ed25519`, `id_ecdsa`
- `.git` (unless explicitly enabled by workspace policy)

## 3. VM vs Host Path Conventions

| Role | Micro-VM Guest Path | Desktop UI Representation |
| --- | --- | --- |
| Uploaded files | `/sessions/<id>/uploads/<file>` | Uploads attachment list |
| Output artifacts | `/sessions/<id>/outputs/<file>` | Outputs drawer (`navis-file://outputs/<file>`) |
| Mounted host folder | `/sessions/<id>/mnt/<alias>/...` | Workspace Folders inspector (`RO`/`RW`/`RWD` badge) |
| Ephemeral scratch | `/sessions/<id>/tmp/...` | Internal only (not exported) |

## 4. Deliverable Checklist

- [ ] No raw API keys, bearer tokens, or private keys written to `outputs/`.
- [ ] All intermediate scripts kept in `tmp/`, not `outputs/`.
- [ ] Every file in `outputs/` verified non-empty and readable.
- [ ] Deletions on `mnt/` performed only under `rwd` after explicit user consent.
