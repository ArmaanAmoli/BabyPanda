---
name: "commit-and-pr"
description: "Use whenever the user asks to commit, push, open or update a pull request, split a large change, create stacked PRs, or ship the current work on GitHub. Produces small, granular commits and small, reviewable PRs."
disable-model-invocation: false
---

Goal: a reviewer can understand each commit in one read and review each PR in one sitting.

## Hard rules

- Do only what was asked. "Commit" means commit. Push and open a PR only when asked to push, open a PR, or ship.
- Never merge a PR. Never commit directly to the default branch.
- Never force-push the default branch. On your own branch use `--force-with-lease`, never `--force`.
- Never skip hooks (`--no-verify`) and never weaken or delete a test to get a green run.
- Never commit secrets, `.env` files, build output, or debug logging.
- Never discard or commit changes that are not part of this task. Leave them and report them.
- Ask before rewriting commits that are already pushed.
- Never say a check passed unless you ran it and saw it pass.

## Keep commands non-interactive

A command that opens an editor, pager or prompt will hang. Set these first:

```bash
export GIT_PAGER=cat GH_PAGER=cat GIT_EDITOR=true GH_PROMPT_DISABLED=1
```

Do not use `git add -p`, `git add -A`, `git add .`, `git commit` without a message, or `git rebase -i`.

## 1. Learn the repo's rules

Read what exists: `CONTRIBUTING.md`, `AGENTS.md` / `BABYPANDA.md`, `.github/PULL_REQUEST_TEMPLATE*`, commitlint config, and `git log -30 --no-merges --oneline`.

**The repo's conventions override this file.** This file fills the gaps.

## 2. Inspect the change

```bash
git status --porcelain
git diff
git diff --staged
git fetch origin
BASE=$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name)
git log --oneline origin/$BASE..HEAD
git diff --shortstat $(git merge-base origin/$BASE HEAD)
```

Read untracked files too; `git diff` does not show them. If `gh` is missing or not logged in, commit locally and tell the user.

## 3. Plan before committing

Write down PRs, the commits inside each, and the files or hunks in each commit.

Size per PR (added + deleted, ignoring lockfiles and generated files):

- Up to 200 lines: good.
- 200 to 400: split if there is a clean seam.
- Over 400: split. If it cannot be split (mechanical rename, generated code), say why in the PR body.

Split by purpose:

- One PR does one thing and closes at most one issue.
- Refactors, formatting, dependency bumps and behavior changes go in separate commits, and in separate PRs when large.
- Tests go in the same PR as the code they test, and in the same commit where practical.
- Docs for a user-facing change go in the same PR.
- Do not reformat lines you did not otherwise change.

Pick the shape:

| Situation | Shape |
| --- | --- |
| One purpose, small | One PR |
| Several unrelated changes | Separate PRs, each branched from the default branch |
| Large change where later parts depend on earlier ones | Stacked PRs (section 7) |

If the plan has more than one PR, show it to the user and wait for approval. Otherwise proceed.

## 4. Commit

Branch first if on the default branch: `git switch -c <type>/<short-slug>` (add the issue number if there is one: `feat/129-session-picker`).

Each commit is one logical change that type-checks on its own. Order them so the foundation comes first (types, then logic, then wiring, then UI).

Stage explicit paths:

```bash
git add path/to/a.ts path/to/a.test.ts
```

To stage only some hunks of a file, write a patch, delete the unwanted hunks from it, and apply it to the index:

```bash
git diff -- path/to/file.ts > /tmp/part.patch
# remove whole unwanted hunks from /tmp/part.patch
git apply --cached --recount /tmp/part.patch
```

Run `git diff --staged` before every commit and check it matches the plan.

Message format (Conventional Commits):

```bash
git commit -F - <<'EOF'
feat(cli): confirm before deleting a session

A single Ctrl+D removed the session with no way to undo it.

Fixes #123
EOF
```

- `type(scope): summary`. Types: feat, fix, refactor, test, docs, style, perf, build, ci, chore. Scope is the package or area.
- Summary is imperative, lower case, no period, 72 characters or fewer.
- The body says why, not a list of files. Skip it only when the summary says everything.
- Mark breaking changes with `!` and a `BREAKING CHANGE:` footer.
- No "wip", "fixes", "address comments" or "update file".

If unpushed commits are already too coarse, back them up and redo them:

```bash
git branch backup/$(date +%s)
git reset $(git merge-base origin/$BASE HEAD)
```

## 5. Verify

Find the real commands in the repo (package scripts, CI workflows). Run type-check, lint and the relevant tests. Format only the files you changed, with the formatter config of their package.

Check that every commit passes by itself:

```bash
git rebase --autostash --update-refs --exec "<type-check command>" $(git merge-base origin/$BASE HEAD)
```

If it stops, fix that commit (`git commit --amend --no-edit`, then `git rebase --continue`) or run `git rebase --abort`. If a failure already exists on the default branch, do not fix it here; report it.

## 6. Open the PR

Check for an existing PR first (`gh pr view`). If there is one, push to it and update its description instead of opening another.

Title: same format as a commit summary. It often becomes the squash commit message.

Body (use the repo's template if it has one):

```markdown
## What
One or two sentences on the change in behavior.

## Why
The problem. `Fixes #123` if there is an issue.

## How to test
Exact commands or steps, and the result you expect.

## Notes for reviewers
Where to look first, trade-offs, what is deliberately left out.
```

Write the body from the actual diff. Do not invent issue numbers, test results or screenshots. For UI changes, ask the user to attach a screenshot or recording.

Before pushing, read `git diff origin/$BASE...HEAD` once as the reviewer would.

```bash
git push -u origin HEAD
gh pr create --draft --base "$BASE" --title "<title>" --body-file /tmp/pr-body.md
```

Open as draft unless the user asks for ready for review.

## 7. Stacked PRs

Use only when a later PR needs an earlier one. Each layer must pass checks and make sense on its own. Keep a stack to about 4 layers.

Needs `gh` 2.90.0+ and the extension (`gh extension install github/gh-stack`; ask before installing). All branches must be in the same repository, so stacks do not work from a fork.

```bash
gh stack init --base "$BASE" feat/export-types   # bottom layer
git branch --show-current                        # confirm before committing
# stage and commit layer 1 only
gh stack add feat/export-server                  # must be on the top branch
# stage and commit layer 2
gh stack add feat/export-cli
# stage and commit layer 3
gh stack submit --auto                           # draft PRs, auto titles
gh stack view --json                             # get PR numbers
gh pr edit <number> --title "<title>" --body-file /tmp/pr-<n>.md
```

Verify (section 5) from the top branch before `submit`. Every PR body gets the sections from section 6.

To change a lower layer after review:

```bash
gh stack checkout feat/export-types
# edit, stage, commit
gh stack rebase --upstack
gh stack push
```

Agent cautions:

- Only `gh stack view --json` or `--short`. Plain `view` opens a full-screen UI.
- Never run `gh stack switch`, `modify` or `merge`.
- Exit code 3 is a rebase conflict: resolve, `git add`, `gh stack rebase --continue`, or `--abort` if unsure.
- Exit code 9 means stacks are not enabled for the repo: tell the user and offer to open the layers one at a time.

## 8. Report

Finish with: PR links (or commit list), checks run and their results, and anything left uncommitted or needing the user.