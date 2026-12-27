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

Rebased from the fork's `1.1.6` release (itself upstream `1.1.3` plus fork patches) onto upstream `1.3.1`, and published as the BRAT-compatible GitHub Release `1.3.2`:

- Release assets: `main.js`, `manifest.json`, and `styles.css` (built by CI)
- BRAT: **Add Beta plugin** → `kalkin7/Obsidian-Seek-knotes`
- Upstream `1.3.0` changed the index format, so the first run after upgrading needs **one-time reindex** (pausable from settings).
- The `1.3.2` tag push did not start a workflow: Actions event delivery was broken at the time (see Verification notes). It was dispatched manually with `gh workflow run Release --ref 1.3.2 -R kalkin7/Obsidian-Seek-knotes`. Tag delivery was verified after the repair with a throwaway tag, so a future release should start on its own; the dispatch step remains the fallback if no run appears.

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
- W3 keeps `yaml.split(/\r?\n/)` and the Unicode-key expression `^([\p{L}\p{N}_-]+):\s*(.*)\r?$` with the `u` flag, so Hangul property keys persist alongside ASCII keys.

After resolving a conflict, inspect the result and continue normally:

```powershell
git add src/chunker.ts
git rebase --continue
```

## Exporting patches

After rebasing, regenerate the exported patches from the upstream baseline. Remove stale patch files first if the commit set changed, then export only the code commits (release, CI, and docs commits are not exported):

```powershell
Remove-Item .\knotes-patches\*.patch -ErrorAction SilentlyContinue
git format-patch <W1>^..<W3> --output-directory knotes-patches -- src
if ($LASTEXITCODE) { throw "format-patch failed for W1..W3" }
git format-patch -1 <sidecar-feat> --output-directory .\_tmp_patch -- src
if ($LASTEXITCODE) { throw "format-patch failed for the sidecar feature" }
git format-patch -1 <sidecar-case-fix> --output-directory .\_tmp_patch2 -- src
if ($LASTEXITCODE) { throw "format-patch failed for the sidecar case fix" }
# rename the two single-commit patches to 0003 and 0004, then delete the temp folders

# a failed or partial export must not pass as a valid set
$found = @(Get-ChildItem .\knotes-patches\*.patch | ForEach-Object { $_.Name.Substring(0, 4) })
foreach ($n in @('0001','0002','0003','0004')) {
    if ($found -notcontains $n) { throw "missing patch $n (found: $($found -join ','))" }
}
if ($found.Count -ne 4) { throw "unexpected patch count: $($found -join ',')" }
```

The `-- src` path filter is required: without it the sidecar patch also carries the fork-only `KNOTES.md` edit, and the whole set then fails to apply to a clean upstream tree. Verify the set before committing it:

```powershell
$check = "..\..\_worktrees\obsidian-seek-knotes\patch-check-$(Get-Date -Format 'yyyyMMddHHmmss')"
if (Test-Path $check) { throw "refusing to reuse an existing path: $check" }
git worktree add --detach $check upstream/main
if ($LASTEXITCODE) { throw "cannot create the verification worktree" }
try {
    foreach ($p in Get-ChildItem .\knotes-patches\*.patch | Sort-Object Name) {
        git -C $check apply $p.FullName
        if ($LASTEXITCODE) { throw "patch does not apply: $($p.Name)" }
    }
} finally {
    # only the worktree this run created is removed
    git worktree remove --force $check | Out-Null
}
```

The tracked `knotes-patches/` directory contains the W1/W3 parser patches, the custom sidecar-path patches (`0003`/`0004`), the read-only companion search API patch (`0005`), the Korean particle normalization patches (`0006` superseded by `0007`), and the read-only companion export API patch (`0008`). They are limited to `src/` so all eight apply in order to a clean `upstream/main` (with LF checkout / `--ignore-whitespace` on Windows CRLF checkouts); fork-only documents and CI/docs churn are intentionally not exported. Keep the set synchronized with the commits on `knotes`; the patch files are review/export artifacts, not a second source of truth.

## What the patches fix

- `0001-fix-chunker-parse-CRLF-YAML-alias-lists-W1.patch` fixes CRLF block-list parsing in `parseFrontmatter`. It closes the alias-indexing hole where a note such as `8_Wiki/entities/업체_LG_U+.md` lost `엘지유플러스` from `chunk.metadata.aliases`.
- `0002-fix-chunker-accept-Unicode-frontmatter-property-keys.patch` fixes CRLF normalization and Unicode frontmatter property keys. It keeps keys such as `상태` and `보험접수번호` in persisted `chunk.metadata.properties`, while retaining ASCII keys such as `document_type`.
- `0005-feat-expose-readonly-search-api.patch` adds `src/search-api.ts` (plus its test) and a thin `SeekPlugin.searchForApi(query, { topK })` hook in `src/main.ts` so companion plugins such as `obsidian-vault-search` on mobile can reuse Seek's on-device hybrid index without Gemini API embeddings.
- `0006-feat-korean-particle-bigram-tokenize.patch` (superseded by `0007`) originally introduced additive Hangul bigrams and particle stripping in `src/korean-tokenize.ts`.
- `0007-fix-korean-particle-normalize.patch` replaces `0006`'s additive bigram expansion with a strict 1-to-1 conservative `normalizeKoreanParticle()` helper directly inside `src/tokenize.ts` (automatically hashed by `ANALYZER_VERSION`), wired symmetrically into `src/bm25.ts` (`processTerm`, `keepStopwordsProcessTerm`) and `src/fusion.ts` (`tokenSet`). It preserves `coverage`, `getQueryBound`, `PREFIX_LAST_TOKEN`, `-term` negation, `titleMatchBoost`, ambiguous 1-syllable Hangul nouns (`입주자대표회의`, `고속도로`, `정형외과`, `어린이`, `경기도`), non-Korean scripts, and mobile index size.
- `0008-feat-expose-readonly-export-api.patch` adds `src/export-api.ts` (plus `src/export-api.test.ts`) and a thin `SeekPlugin.exportIndexForCompanion(options?)` (`version: 1`) hook in `src/main.ts` so companion plugins such as `obsidian-vault-search` can export verified read-only 384-dim vectors and chunk metadata (`normalizeExportBatchSize`, `lexicalOnly` body hydration, `{ ids, vecs }` fallback, and snapshot consistency check) without relying on private `plugin.store` internals.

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

The worktree below is **detached and test-only**: the primary worktree already holds `knotes`, so git will not check `knotes` out a second time. Release from the primary checkout as usual and run `npm test` in an LF worktree at the same commit; the release checklist below now creates that worktree itself. The version bump touches `package.json`, `package-lock.json`, `manifest.json`, and `versions.json` only, so fixture content stays identical between the two checkouts.

```powershell
# one-off LF verification worktree
git -c core.autocrlf=false worktree add --detach ..\..\_worktrees\obsidian-seek-knotes\verify-lf-1.3.1 knotes
```

- GitHub Actions push and tag triggers stopped firing on this repository: until 2026-12-12 all three runs in the repository history were manual `workflow_dispatch`, and `CI` had never run since it was added. Re-registering Actions restored event delivery; verification push produced successful CI run `48982559113`, and a throwaway tag push started the Release workflow on its own (run `48984052081`).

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

### Verifying tag delivery without touching a published tag

Never move, recreate, or delete a published tag to test event delivery. Instead, push a throwaway tag that no release can ever match, assert the exact outcome, then delete only the tag this run created:

```powershell
$repo = 'kalkin7/Obsidian-Seek-knotes'
$sha = git rev-parse HEAD
# matches the workflow's '*.*.*' filter; '_' keeps it out of any valid version, and a
# GUID suffix keeps concurrent runs independent
$probe = "0.0.0_probe_$([guid]::NewGuid().ToString('N').Substring(0,12))"

# 0. the tag must not exist anywhere, must not equal the manifest version, and the
#    tagged commit must carry the exact release.yml that was reviewed
$localRef = git tag -l $probe
if ($LASTEXITCODE) { throw "cannot query local tags" }
if ($localRef) { throw "local probe tag already exists" }
$remoteRef = git ls-remote --tags origin "refs/tags/$probe"
if ($LASTEXITCODE) { throw "cannot query origin tags" }
if ($remoteRef) { throw "remote probe tag already exists" }

$manifestText = (git show "${sha}:manifest.json") -join "`n"
if ($LASTEXITCODE) { throw "cannot read manifest at $sha" }
$manifestVersion = ($manifestText | ConvertFrom-Json).version
if ($manifestVersion -eq $probe) { throw "probe name equals the manifest version" }

# Pin the reviewed workflow by blob id instead of grepping for keywords: a workflow
# that kept the diagnostic string but dropped its `exit 1` would pass a string check
# and could publish the probe. Set $reviewedWorkflowBlob from the reviewed commit
# (`git rev-parse <reviewed-sha>:.github/workflows/release.yml`) and update it
# whenever release.yml changes.
$reviewedWorkflowBlob = '<reviewed-release-yml-blob>'
$probeWorkflowBlob = git rev-parse "${sha}:.github/workflows/release.yml"
if ($LASTEXITCODE) { throw "cannot read release workflow at $sha" }
if ($probeWorkflowBlob -ne $reviewedWorkflowBlob) { throw "release.yml at $sha is not the reviewed workflow" }

# 1. create and push only that tag
git tag $probe $sha
if ($LASTEXITCODE) { throw "cannot create probe tag" }
git push origin "refs/tags/${probe}:refs/tags/${probe}"
if ($LASTEXITCODE) { throw "probe tag push failed" }
$pushed = git ls-remote --tags origin "refs/tags/$probe"
if ($LASTEXITCODE) { throw "cannot confirm the probe tag on origin" }
if (-not $pushed) { throw "probe tag did not reach origin" }

# 2. the workflow must start on its own, from the push event, headed by the probe tag
$runId = $null
for ($i = 0; $i -lt 12 -and -not $runId; $i++) {
    Start-Sleep -Seconds 5
    $runs = gh run list -R $repo --workflow release.yml --event push --commit $sha --json databaseId,headBranch
    if ($LASTEXITCODE) { throw "gh run list failed" }
    $runId = ($runs | ConvertFrom-Json | Where-Object { $_.headBranch -eq $probe } | Select-Object -First 1).databaseId
}
if (-not $runId) { throw "tag push did not start a release run" }

# 3. expected shape: Test and Build succeed, the version guard fails because of the
#    mismatch, and publishing is skipped
gh run watch $runId -R $repo --exit-status
if ($LASTEXITCODE -eq 0) { throw "probe run unexpectedly succeeded" }
$steps = gh run view $runId -R $repo --json jobs --jq '.jobs[].steps[] | "\(.name)=\(.conclusion)"'
if ($LASTEXITCODE) { throw "cannot read probe run steps" }
foreach ($expected in @('Test=success','Build plugin=success','Verify tag and manifest version=failure','Publish GitHub Release=skipped')) {
    if ($steps -notcontains $expected) { throw "unexpected probe outcome, missing: $expected" }
}
$failedLog = (gh run view $runId -R $repo --log-failed) -join "`n"
if ($LASTEXITCODE) { throw "cannot read the failed step log" }
# Match the expanded diagnostic, not the static phrase: the log also echoes the
# script source, which contains that phrase before it ever runs.
$expectedDiagnostic = "Tag $probe does not match manifest version $manifestVersion"
if ($failedLog -notmatch [regex]::Escape($expectedDiagnostic)) { throw "the probe failed for a reason other than a version mismatch" }

# 4. no release may exist for the probe
$response = gh api "repos/$repo/releases/tags/$probe" --include 2>&1
$statusLine = ($response | Select-String -Pattern '^HTTP/' | Select-Object -First 1).Line
if ($statusLine -match ' 200') { throw "a release was created for the probe tag" }
if ($statusLine -notmatch ' 404') { throw "unexpected release lookup status: $statusLine" }

# 5. delete only the tag this run created, then confirm both sides are gone
git push --force-with-lease="refs/tags/${probe}:$sha" origin ":refs/tags/$probe"
if ($LASTEXITCODE) { throw "probe tag delete rejected; the remote ref moved" }
git update-ref -d "refs/tags/$probe" $sha
if ($LASTEXITCODE) { throw "local probe tag delete failed or the local tag moved" }
$remoteLeft = git ls-remote --tags origin "refs/tags/$probe"
if ($LASTEXITCODE) { throw "cannot confirm remote probe removal" }
if ($remoteLeft) { throw "remote probe tag still exists" }
$localLeft = git tag -l $probe
if ($LASTEXITCODE) { throw "cannot confirm local probe removal" }
if ($localLeft) { throw "local probe tag still exists" }
```

A failed probe run in the history is expected and is the evidence that the version guard works. Do not "fix" it by re-running.

If any step throws after the tag was pushed, do not delete blindly: the probe may already own a release. Check `gh release list -R $repo` and `gh api repos/$repo/releases/tags/<probe>` first, then delete the tag with the same `--force-with-lease` command. Leaving an unreleased probe tag in place is recoverable; deleting a tag a release points at is not.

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
# `npm test` is CRLF-sensitive on this machine, so run it in an LF worktree at this
# commit, then do the bump and build in this checkout.
$lf = "..\..\_worktrees\obsidian-seek-knotes\release-lf"
if (Test-Path $lf) { throw "refusing to reuse an existing path: $lf" }
git -c core.autocrlf=false worktree add --detach $lf HEAD
if ($LASTEXITCODE) { throw "cannot create the LF test worktree" }
try {
    if ((git -C $lf rev-parse HEAD) -ne (git rev-parse HEAD)) { throw "LF worktree HEAD differs from this checkout" }
    npm --prefix $lf ci
    if ($LASTEXITCODE) { throw "npm ci failed in the LF worktree" }
    npm --prefix $lf test
    if ($LASTEXITCODE) { throw "tests failed in the LF worktree" }
} finally {
    git worktree remove --force $lf | Out-Null
}

npm ci
if ($LASTEXITCODE) { throw "npm ci failed" }
npm version <version> --no-git-tag-version
if ($LASTEXITCODE) { throw "npm version failed" }
npm run typecheck
if ($LASTEXITCODE) { throw "typecheck failed" }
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

# 4. find the run for THIS tag. Registration can lag, so poll for a bounded period
# before dispatching: a blind dispatch would start a second run that tries to
# recreate the release. Filter by the tag name as well as the commit, so a probe
# or another tag's run on the same commit is never mistaken for this release.
$tag = '<version>'
$sha = git rev-parse HEAD
$runId = $null
for ($i = 0; $i -lt 12 -and -not $runId; $i++) {
    Start-Sleep -Seconds 5
    $runs = gh run list -R $repo --workflow release.yml --commit $sha --json databaseId,headBranch
    if ($LASTEXITCODE) { throw "gh run list failed" }
    $runId = ($runs | ConvertFrom-Json | Where-Object { $_.headBranch -eq $tag } | Select-Object -First 1).databaseId
}
if (-not $runId) {
    # still no run after ~60s -> start it against the tag (a branch ref skips the job)
    gh workflow run release.yml -R $repo --ref $tag
    if ($LASTEXITCODE) { throw "dispatch failed" }
    for ($i = 0; $i -lt 12 -and -not $runId; $i++) {
        Start-Sleep -Seconds 5
        $runs = gh run list -R $repo --workflow release.yml --commit $sha --json databaseId,headBranch
        if ($LASTEXITCODE) { throw "gh run list failed" }
        $runId = ($runs | ConvertFrom-Json | Where-Object { $_.headBranch -eq $tag } | Select-Object -First 1).databaseId
    }
}
if (-not $runId) { throw "no release run for $tag on $sha" }

# 5. wait for that run to finish, then verify all three assets are present
gh run watch $runId -R $repo --exit-status
if ($LASTEXITCODE) { throw "release run failed" }
$assets = gh release view <version> -R $repo --json assets --jq '.assets[].name'
if ($LASTEXITCODE) { throw "cannot read release assets" }
foreach ($a in @('main.js','manifest.json','styles.css')) {
    if ($assets -notcontains $a) { throw "missing release asset: $a" }
}
```

Every step is checked because PowerShell does not stop on a failed native command by default; an unchecked rejected branch push would otherwise let the tag push and the release go ahead, and an unchecked `git add` could commit `npm version`'s partial staging without the package-version updates. Never use `git push --tags`, and never create an unreleased tag that survives: this fork must not keep tags it did not release, and must never move or delete a published tag. The single exception is the throwaway probe in Verification notes, which is created, asserted, and deleted in one run. If the branch push is rejected, stop and re-check `origin/knotes` instead of pushing the tag. If upstream uses the same version after a rebase, bump the fork to the next patch version before releasing. Keep the plugin id `seek`, and never overwrite the production K_Notes installation.
