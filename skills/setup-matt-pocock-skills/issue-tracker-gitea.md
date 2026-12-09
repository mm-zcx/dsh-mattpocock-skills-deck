# Issue tracker: Gitea

Issues and specs for this repo live as Gitea issues. Use the official [`tea`](https://gitea.com/gitea/tea) CLI for all operations.

Ensure `tea` is installed on `PATH` and authenticated via `tea login add` or environment variables (`TEA_HOST`, `TEA_TOKEN`).

## Conventions

- **Create an issue**: `tea issues create --title "..." --description "..."`. Pass `-r owner/repo` explicitly if the repository cannot be inferred from the working directory.
- **Read an issue**: `tea issues view <number> --comments`. Use `-o json` for machine-readable output (strip any leading `NOTE:` line before parsing JSON).
- **List issues**: `tea issues list -o json` with `--labels` or `--state` filters as needed.
- **Comment on an issue**: `tea comment <number> "..."` (or `tea comment -r owner/repo <number> "..."`).
- **Apply / remove labels & edit**: `tea issues edit <number> --add-labels "..." --remove-labels "..."` (also supports `--add-assignees "..."` and `--milestone "..."`; check `tea issues edit --help` for exact flags on your installed `tea` version).
- **Close / reopen**: `tea issues close <number>` and `tea issues reopen <number>`. `tea issues close` does not accept a closing comment, so post the explanation first with `tea comment <number> "..."`, then close.
- **Pull requests**: Gitea uses `tea pulls ...`: `tea pulls create --title "..." --description "..." --base main --head feature-branch`, `tea pulls list`, `tea pulls view --index <number>`, `tea comment <number> "..."`, `tea pulls review <number>`, `tea pulls approve <number> "..."`, `tea pulls reject <number> "..."`, and `tea pulls merge <number>`.

Prefer running commands inside the repository root so `tea` infers `owner/repo` and matches the login from `git remote -v`. When multiple Gitea instances exist, pass `--login <name>` (or set `TEA_HOST` and `TEA_TOKEN`).

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external pull requests as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `tea pulls` equivalents:

- **Read a PR**: `tea pulls view --index <number> --comments` (and `tea pulls checkout <number>` or `tea api repos/<owner>/<repo>/pulls/<number>.diff` for the diff).
- **List external PRs for triage**: `tea pulls list -o json`, keeping only PRs whose author is not a repository collaborator or owner (a contributor's PR, not a maintainer's in-flight work).
- **Comment / label / close**: `tea comment <number> "..."`, `tea issues edit <number> --add-labels` / `--remove-labels`, `tea pulls close <number>`.

Gitea shares a single numeric sequence per repository for issues and pull requests (every PR carries a non-null `pull_request` field in REST responses).

## When a skill says "publish to the issue tracker"

Create a Gitea issue.

## When a skill says "fetch the relevant ticket"

Run `tea issues view <number> --comments`.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body (`tea issues create --title "..." --description "..." --labels wayfinder:map`).
- **Child ticket**: Gitea has no native parent-child issue hierarchy, so ownership is recorded by a hidden header marker `<!-- DSH-PARENT: <map> -->` at the top of the description (before the first Markdown heading; legacy `Part of #<map>` lines are recognized on read and normalized to `<!-- DSH-PARENT: <map> -->` on write), along with a `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`) label. Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: Gitea's **native issue dependency** (`GET/POST/DELETE /api/v1/repos/{owner}/{repo}/issues/{index}/dependencies` via `tea api`) is the canonical, UI-visible representation. When issue dependencies are disabled on the repository or instance (403/404/501), fall back to paired markers at the top of the description: a visible `Blocked by: #<n>, #<n>` line plus a hidden machine line `<!-- DSH-BLOCKED-BY: <n>, <n> -->`. A ticket is unblocked when every blocker is closed.
- **Frontier query**: scan issues (`type=issues`, excluding PRs) carrying `<!-- DSH-PARENT: <map> -->` and a `wayfinder:<type>` label; drop any with an open blocker (from native `/dependencies`, or from `<!-- DSH-BLOCKED-BY: ... -->` / `Blocked by:` fallback when native dependencies are unavailable) or an assignee; first in map order wins.
- **Claim**: `tea issues edit <n> --add-assignees <me>`, the session's first write.
- **Resolve**: `tea comment <n> "<answer>"`, then `tea issues close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
