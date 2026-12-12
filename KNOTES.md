# K_Notes Seek fork

This repository is a rebase-friendly fork of [Seek](https://github.com/ryan-manor/Obsidian-Seek) for the K_Notes integration plan. It keeps the plugin id `seek`; the fork now tracks upstream `1.3.1` and the current fork release is `1.3.2`.

Upstream `1.3.0` changed the index format: the first run after this upgrade needs a **one-time reindex** (it can be paused from settings).

Remotes:

- `origin` = `https://github.com/kalkin7/Obsidian-Seek-knotes.git` (our `knotes` branch)
- `upstream` = `https://github.com/ryan-manor/Obsidian-Seek.git` (official Seek)

Work on `knotes`. Do not open a PR to upstream unless that is an explicit later decision. Do not install this fork over production K_Notes Seek.

## Branch topology

`knotes` is the default branch of `kalkin7/Obsidian-Seek-knotes`, and it is the only development and release branch. The old `main` branch was removed after the 1.3.2 release (it had been left at upstream `1.1.3` plus fork CI commits and contained no unique content).

| Item | Setting |
|---|---|
| Default / development / release branch | `knotes` |
| Upstream tracking | `upstream/main` (remotes: `origin` = fork, `upstream` = official Seek) |
| Sync method | `git rebase upstream/main` on `knotes` |
| Custom patches | commits on `knotes` plus `knotes-patches/*.patch` |
| Release tags | created on a verified commit of `knotes`, never moved or deleted |
| Force-push target | `knotes` only, always `--force-with-lease` |

Development history may be rewritten; published history (tags and GitHub Releases) must not be. A tag keeps pointing at the commit that was actually released even after the next rebase changes every `knotes` commit id.

## Release 1.3.2

Rebased from upstream `1.1.6` onto upstream `1.3.1` and published as the BRAT-compatible GitHub Release `1.3.2`:

- Release assets: `main.js`, `manifest.json`, and `styles.css` (built by CI)
- BRAT: **Add Beta plugin** → `kalkin7/Obsidian-Seek-knotes`
- Upstream `1.3.0` changed the index format, so the first run after upgrading needs **one-time reindex** (pausable from settings).
- The `1.3.2` tag push did not start a workflow: Actions event delivery was broken at the time (see Verification notes). It was dispatched manually with `gh workflow run Release --ref 1.3.2 -R kalkin7/Obsidian-Seek-knotes`. Automatic tag delivery has not been re-verified since the repair, so keep the dispatch fallback.

## Release 1.1.4

The W1/W3 changes are published as the BRAT-compatible GitHub Release `1.1.4`:

- `https://github.com/kalkin7/Obsidian-Seek-knotes`
- Release assets: `main.js`, `manifest.json`, and `styles.css`
- BRAT: **Add Beta plugin** → `kalkin7/Obsidian-Seek-knotes`

The source branch is `knotes`; generated `main.js` remains a release/build artifact and is not tracked in Git. Release `1.1.4` predates the tag-release workflow and was published manually.

## Rebase cookbook

From this repository:

```powershell
Set-Location "C:\Users\kalkin7\Dev\1_Github\Obsidian-Seek-knotes"
git switch knotes
if ($LASTEXITCODE) { throw "cannot switch to knotes" }

git fetch origin --prune --no-tags
if ($LASTEXITCODE) { throw "origin fetch failed" }
git fetch upstream --no-tags
if ($LASTEXITCODE) { throw "upstream fetch failed" }

# Freeze the remote tip BEFORE rewriting anything. This value is the lease used by
# the later force-push, so a remote change landing after this point makes the push
# fail instead of being silently overwritten.
$lease = git rev-parse --verify refs/remotes/origin/knotes
if ($LASTEXITCODE) { throw "origin/knotes is missing" }
git merge-base --is-ancestor $lease HEAD
if ($LASTEXITCODE) { throw "local HEAD is behind origin/knotes; review it first" }

$old = git rev-parse HEAD
$base = git merge-base HEAD upstream/main
git rebase upstream/main
if ($LASTEXITCODE) { throw "rebase failed" }
```

`--no-tags` keeps upstream's release tags out of this fork's local tag namespace, and the explicit `git switch knotes` matters: a checkout may be left on another branch (the primary worktree can lag behind `origin/knotes`), while every later command in this document pushes `knotes` regardless of what is checked out. Confirm the branch before continuing:

```powershell
if ((git branch --show-current) -ne 'knotes') { throw "not on knotes" }
```

The lease only exists in the session that captured it. If the session may end before the release, record it and restore the same value instead of recomputing it from the current remote tip:

```powershell
$lease | Set-Content .git\knotes-lease.txt
# later session: $lease = Get-Content .git\knotes-lease.txt
```

After the rebase, verify that the fork's patch set survived before pushing:

```powershell
git range-diff "$base..$old" "upstream/main..HEAD"
git log --oneline upstream/main..HEAD
git diff --stat upstream/main...HEAD
```

Expected conflicts when rebasing onto `1.3.x`:

- `manifest.json`, `package.json`, `package-lock.json`, `versions.json` in the replayed fork release commits. These are version-number-only conflicts: resolve them with `git checkout --ours -- <file>` so upstream's version wins, and bump the fork version once at the end instead of replaying historical fork versions.
- `CHANGELOG.md`: keep upstream's release sections and re-add the fork's custom-release section below them.
- `src/main.ts` and `src/types.ts` around the `sidecar-path` hooks. Keep upstream's imports, field comments, and `settingsRev`, and add `sidecarIndexCustomPath` on top.
- `src/chunker.ts` in `parseFrontmatter` (W1/W3). This did not conflict against `1.3.1`, but it is still the expected area.

Preserve both parser fixes when resolving chunker conflicts:

- W1 keeps the list-item expression `^\s+-\s*(.+)\r?$` so CRLF YAML alias lists retain values such as `엘지유플러스`.
- W3 keeps `yaml.split(/\r?\n/)` and the Unicode-key expression `^[\p{L}\p{N}_-]+:\s*(.*)\r?$` with the `u` flag, so Hangul property keys persist alongside ASCII keys.

After resolving a conflict, inspect the result and continue normally:

```powershell
git add src/chunker.ts
git rebase --continue
```

## Exporting patches

After rebasing, regenerate the exported patches from the upstream baseline. Remove stale patch files first if the commit set changed, then export only the code commits (release, CI, and docs commits are not exported):

```powershell
Remove-Item .\knotes-patches\*.patch -ErrorAction SilentlyContinue
git format-patch <W1>^..<W3> --output-directory knotes-patches
git format-patch -1 <sidecar-feat> --output-directory .\_tmp_patch
git format-patch -1 <sidecar-case-fix> --output-directory .\_tmp_patch2
# rename the two single-commit patches to 0003 and 0004, then delete the temp folders
```

The tracked `knotes-patches/` directory contains the W1/W3 parser patches and the custom sidecar-path patches (`0003`/`0004`). Keep it synchronized with the commits on `knotes`; the patch files are review/export artifacts, not a second source of truth.

## What the patches fix

- `0001-fix-chunker-parse-CRLF-YAML-alias-lists-W1.patch` fixes CRLF block-list parsing in `parseFrontmatter`. It closes the alias-indexing hole where a note such as `8_Wiki/entities/업체_LG_U+.md` lost `엘지유플러스` from `chunk.metadata.aliases`.
- `0002-fix-chunker-accept-Unicode-frontmatter-property-keys.patch` fixes CRLF normalization and Unicode frontmatter property keys. It keeps keys such as `상태` and `보험접수번호` in persisted `chunk.metadata.properties`, while retaining ASCII keys such as `document_type`.

## Installation boundary and later live checks

Do **not** install or copy this fork over the production K_Notes Seek plugin at:

```text
C:\Cloud\GoogleDrive(HSC)\2_Areas\Apps\Obsidian\Vault\K_Notes\.obsidian\plugins\seek\
```

The 1.1.4 source and build were verified, and the isolated test-vault live checks passed. Production K_Notes was not overwritten. The confirmation queries used were:

```text
엘지유플러스
상태:최종 결과보고서 수령 완료
보험접수번호:2025-9883784
```

Do not use `vault=K_Notes` or the `obsidian` search command as part of this fork's verification.

## Custom sidecar index folder

Seek's Index settings now have a `Custom vault folder` option. Enter a vault-relative path such as `9_system/seek-index` in `sidecarIndexCustomPath`; absolute paths, `..`, and `.obsidian` (case-insensitive) are rejected. Existing `config` and `visible` choices are unchanged. The selected directory is captured on reload, and Seek moves the previous sidecar files before hydrate when possible, so changing the location does not require re-embedding. The sidecar file format and `search.ts`/`sidecar.ts` contracts are unchanged.

This feature is intentionally isolated to `src/sidecar-path.ts` plus small hooks in `types.ts`, `settings-tab.ts`, and `main.ts`. When rebasing, resolve conflicts in those hooks while keeping upstream changes in the surrounding code. Do not hand-edit `knotes-patches/`; regenerate it from the resulting commits.

## Verification notes

- Run the suite on a checkout with `core.autocrlf=false`. This machine has a system-wide `core.autocrlf=true`, so a normal checkout gives the fixtures CRLF line endings and `src/atoms.test.ts` plus `src/token-budget.test.ts` fail (13 tests) on upstream `1.3.1` as well. With LF fixtures all 1400 tests pass.

```powershell
# one-off LF verification worktree
git -c core.autocrlf=false worktree add --detach ..\..\_worktrees\obsidian-seek-knotes\verify-lf-1.3.1 knotes
```

- GitHub Actions push and tag triggers stopped firing on this repository: until 2026-12-12 all three runs in the repository history were manual `workflow_dispatch`, and `CI` had never run since it was added. Re-registering Actions restored **branch** event delivery: verification push produced successful CI run `48982559113`. Automatic **tag** delivery has not been re-tested and must not be tested by moving or recreating `1.3.2`.

This is historical administrator remediation, not part of a normal release. It disables Actions repository-wide, so record the current policy first and restore it afterwards:

```powershell
$repo = 'repos/kalkin7/Obsidian-Seek-knotes'
gh api "$repo/actions/permissions"
if ($LASTEXITCODE) { throw "cannot read actions permissions" }

gh api -X PUT "$repo/actions/permissions" -F enabled=false
if ($LASTEXITCODE) { throw "failed to disable Actions; still enabled?" }

gh api -X PUT "$repo/actions/permissions" -F enabled=true
if ($LASTEXITCODE) { throw "failed to re-enable Actions; repository is still disabled" }

# Confirm Actions and the original policy are back
gh api "$repo/actions/permissions"
gh api "$repo/actions/workflows" --jq '.workflows[] | "\(.name): \(.state)"'
```

- The same outage originally affected the `1.3.2` tag push. If a tag push produces no run after a future change, use the dispatch step in the release checklist below rather than re-tagging.

## BRAT release checklist

BRAT installs the GitHub Release assets, so a release must use a new tag matching `manifest.json.version` and must attach the CI-built `main.js`, `manifest.json`, and `styles.css`. Run this from `knotes`, working tree clean, after the rebase cookbook above, in the **same PowerShell session**: `$lease` must be the pre-rebase `origin/knotes` commit this session actually reviewed. A fresh session has no such value — recover the recorded SHA instead of recomputing it from the current remote tip.

This repository's `gh` default resolves to `upstream` (`remote.upstream.gh-resolved = base`), so **every** `gh` command below passes `-R kalkin7/Obsidian-Seek-knotes`. Without it, `gh release view` and `gh workflow run` act on the official Seek repository.

```powershell
$repo = 'kalkin7/Obsidian-Seek-knotes'

git switch knotes
if ($LASTEXITCODE) { throw "cannot switch to knotes" }
if ((git branch --show-current) -ne 'knotes') { throw "not on knotes" }
$dirty = git status --porcelain
if ($LASTEXITCODE -or $dirty) { throw "working tree is not clean" }

# The lease is the commit reviewed BEFORE the rebase. Never substitute the current
# origin/knotes here: that would authorise overwriting changes nobody reviewed.
if (-not $lease) { throw "missing the reviewed lease; restore the recorded SHA first" }

# 1. pick an unused version (higher than upstream and any fork release)
git show upstream/main:manifest.json
if ($LASTEXITCODE) { throw "cannot read upstream manifest" }
git ls-remote --tags --refs origin
if ($LASTEXITCODE) { throw "cannot list origin tags" }
git ls-remote --tags --refs upstream
if ($LASTEXITCODE) { throw "cannot list upstream tags" }

# 2. bump and verify
npm ci
if ($LASTEXITCODE) { throw "npm ci failed" }
npm version <version> --no-git-tag-version
if ($LASTEXITCODE) { throw "npm version failed" }
npm run typecheck
if ($LASTEXITCODE) { throw "typecheck failed" }
npm test
if ($LASTEXITCODE) { throw "tests failed" }
npm run build
if ($LASTEXITCODE) { throw "build failed" }

git add package.json package-lock.json manifest.json versions.json
if ($LASTEXITCODE) { throw "git add failed" }
$staged = git diff --cached --name-only
foreach ($f in @('package.json','package-lock.json','manifest.json','versions.json')) {
    if ($staged -notcontains $f) { throw "not staged: $f" }
}
git commit -m "chore: release <version>"
if ($LASTEXITCODE) { throw "commit failed" }
git tag <version>
if ($LASTEXITCODE) { throw "tag creation failed" }

# 3. push only knotes (with the lease frozen before the rebase), then this one tag
git push --force-with-lease="refs/heads/knotes:$lease" origin HEAD:refs/heads/knotes
if ($LASTEXITCODE) { throw "branch push rejected; do not publish the tag" }
git push origin "refs/tags/<version>:refs/tags/<version>"
if ($LASTEXITCODE) { throw "tag push failed" }

# 4. find the run for this commit. Registration can lag, so poll for a bounded
# period before dispatching: a blind dispatch would start a second run that tries
# to recreate the release. A failed lookup aborts instead of looking like "no run".
$sha = git rev-parse HEAD
$runId = $null
for ($i = 0; $i -lt 12 -and -not $runId; $i++) {
    Start-Sleep -Seconds 5
    $runId = gh run list -R $repo --workflow release.yml --commit $sha --json databaseId --jq '.[0].databaseId // empty'
    if ($LASTEXITCODE) { throw "gh run list failed" }
}
if (-not $runId) {
    # still no run after ~60s -> start it against the tag (a branch ref skips the job)
    gh workflow run release.yml -R $repo --ref <version>
    if ($LASTEXITCODE) { throw "dispatch failed" }
    for ($i = 0; $i -lt 12 -and -not $runId; $i++) {
        Start-Sleep -Seconds 5
        $runId = gh run list -R $repo --workflow release.yml --commit $sha --json databaseId --jq '.[0].databaseId // empty'
        if ($LASTEXITCODE) { throw "gh run list failed" }
    }
}
if (-not $runId) { throw "no release run for $sha" }

# 5. wait for that run to finish, then verify all three assets are present
gh run watch $runId -R $repo --exit-status
if ($LASTEXITCODE) { throw "release run failed" }
$assets = gh release view <version> -R $repo --json assets --jq '.assets[].name'
if ($LASTEXITCODE) { throw "cannot read release assets" }
foreach ($a in @('main.js','manifest.json','styles.css')) {
    if ($assets -notcontains $a) { throw "missing release asset: $a" }
}
```

Every step is checked because PowerShell does not stop on a failed native command by default; an unchecked rejected branch push would otherwise let the tag push and the release go ahead, and an unchecked `git add` could commit `npm version`'s partial staging without the package-version updates. Never use `git push --tags`: this fork must not create tags it did not release, and must never move or delete a published tag. If the branch push is rejected, stop and re-check `origin/knotes` instead of pushing the tag. If upstream uses the same version after a rebase, bump the fork to the next patch version before releasing. Keep the plugin id `seek`, and never overwrite the production K_Notes installation.
