# K_Notes Seek fork

Rebase-friendly fork of [Seek](https://github.com/ryan-manor/Obsidian-Seek) for the K_Notes vault.
Current fork base: upstream **2.0.3** (`51a4496`). Fork release version: **2.0.4**.

The fork uses plugin id **`seek-knotes`** (name `Seek K_Notes`) so Obsidian's official `seek`
updates can never overwrite it. The CLI namespace and URI scheme remain `seek` for compatibility
(`obsidian seek:search ...`, `obsidian://seek?...`).

## Branches and remotes

- `origin` = `https://github.com/kalkin7/Obsidian-Seek-knotes.git`
- `upstream` = `https://github.com/ryan-manor/Obsidian-Seek.git`
- Current development branch: `knotes-2.0.3` (based on upstream tag `2.0.3`)
- Historical branch: `knotes` (1.3.4 and earlier, upstream 1.3.x based)

Future upstream sync: rebase the fork branch onto the new upstream release, keep the fork patch
commits on top, bump `manifest.json`/`package.json`/`package-lock.json`/`versions.json`, rebuild
`main.js`, and tag the release with the manifest version. Release tags are never moved.

## Fork changes on top of upstream 2.0.3

- Plugin id `seek-knotes`, name `Seek K_Notes`, version `2.0.4`.
- Optional custom sidecar folder (`sidecarIndexLocation: 'custom'` + `sidecarIndexCustomPath`),
  with case-variant rejection of `.obsidian`. Sidecar migration is all-or-nothing and preserves
  `bm25.<device>.bin.gz`/legacy `.json.gz`, `.tmp` artifacts.
- Sidecar cleanup only reaps realistic device ids (`desktop-*`/`mobile-*`) so a custom sidecar
  folder pointing at a shared note folder cannot delete unrelated files.
- Korean particle normalization (`normalizeKoreanParticle` in `src/tokenize.ts`) wired through
  BM25 and fusion; changes `ANALYZER_VERSION`, so the lexical snapshot refits automatically.
- Read-only companion APIs: `SeekPlugin.searchForApi()` (uses `ensureSearchReady()`, so keyword-only
  fallback still works) and `SeekPlugin.exportIndexForCompanion()` (export holds the orchestrator
  write mutex for a consistent snapshot).
- WASM CPU threads: configurable per-device in Settings → Seek → Model & performance → CPU indexing
  threads (`localStorage` key `seek-cpu-threads`). Empty = Auto (up to 24 threads, capped by
  `hardwareConcurrency`); explicit value 1..hardwareConcurrency. Passed through `LocalEmbedder` →
  iframe load payload → jina ORT session and generic WASM pipeline. Takes effect on next model load.
- Desktop background indexing: catch-up indexing is no longer blocked by `activeDocument.hidden`
  on desktop (mobile keeps the hidden-window stop for jetsam safety). Manual commit retries use the
  same desktop rule.
- Seek-only excluded folders: `excludedFolders` in `data.json` (Settings → Index → Advanced settings
  → Seek 추가 제외 폴더). Applies on top of Obsidian's Excluded files via `shouldIndexPath`, and
  changing it runs an immediate model-free structural deletion pass via `requestIndexCatchUp()`.
- Korean UI localization for settings, search modal, banners, and user notices. Diagnostic logs,
  report data, and developer error text stay English.
- Existing 1.3.x parser patches W1/W3 (CRLF YAML alias lists, Unicode frontmatter keys) are
  superseded by upstream 2.0.x's full YAML parser and were intentionally not ported again.

## Upgrading from the official `seek` plugin (manual one-time migration)

Obsidian treats `seek-knotes` as a separate plugin, so it cannot automatically see `seek`'s
settings, IndexedDB database, or sidecar folder.

1. Disable the official `seek` plugin and close Obsidian.
2. Move `.obsidian/plugins/seek` to `.obsidian/plugins/seek-knotes` (this carries `data.json`,
   `logs/`, and the default sidecar `index/`).
3. Replace `"seek"` with `"seek-knotes"` in `.obsidian/community-plugins.json`.
4. Copy the fork build's `main.js`, `manifest.json`, and `styles.css` into
   `.obsidian/plugins/seek-knotes/`.
5. Remove or clear the stale `seek:<vaultScope>-sidecar-last-dir` localStorage entry if the old
   fork used a custom sidecar path, and keep `sidecarIndexLocation` consistent across synced PCs.
6. Restart Obsidian. The new plugin id creates a new IndexedDB namespace; the sidecar in the moved
   `index/` folder rehydrates it automatically (no re-embedding when model/chunker identity match).
7. Update `obsidian-vault-search` to a build whose Seek bridge tries `seek-knotes` then `seek`.

In the live K_Notes vault this migration was already performed on 2026-12-29; `sidecarIndexLocation`
is `config` and the synced sidecar lives at `.obsidian/plugins/seek-knotes/index`.

## Companion interoperability

- `obsidian-vault-search` resolves `seek-knotes` first, then `seek`, for both plugin lookup and
  the enabled-plugin check.
- **Known limitation:** the K_Notes mobile export package (`knotes-mobile/1`) in
  `obsidian-vault-search` is pinned to the Granite 384-dim model/revision. Seek 2.0.x defaults to
  Jina 768-dim, so vector export to that mobile format is rejected by the companion diagnostics.
  This is not truncated or silently converted; migrate the companion format/model contract
  together if mobile export with Jina is required. A Seek build with `SEEK_MODEL=granite` retains
  the old 384-dim contract.

## Build and verification

```powershell
Set-Location "C:\Users\manager\Dev\1_Github\Obsidian-Seek-knotes"
npm ci
npm run typecheck
npm run build
npm test -- --run
```

Note: on a Windows checkout with `core.autocrlf=true`, the LF-sensitive fixture tests
(`atoms.test.ts`, `token-budget.test.ts`, and one `pack-lookahead.test.ts` case) fail on upstream
2.0.3 as well. Use an LF worktree/checkout (`git -c core.autocrlf=false ...`) to verify all tests.

Deploy to K_Notes:

```powershell
Copy-Item main.js manifest.json styles.css `
  "C:\Cloud\GoogleDrive(HSC)\2_Areas\Apps\Obsidian\Vault\K_Notes\.obsidian\plugins\seek-knotes\" -Force
```

Then reload the plugin/Obsidian. BRAT installs from GitHub Releases whose tag equals
`manifest.json` version (`2.0.4` for this fork), with `main.js`, `manifest.json`, `styles.css`
attached by the release workflow.
