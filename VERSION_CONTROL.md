# How we manage versions of this app

This project uses a simple system called **GitHub Flow**. It is easy to follow
and it keeps every version safe, so we can always go back to an older version
if something goes wrong.

## The branches

- **`main`** — the latest working version of the app. This branch must always
  be in a good, tested state. We never push unfinished work straight here.
- **`release/version-3`** — a permanent copy of Version 3, exactly as it was
  finished. We keep one `release/version-X` branch for every big version, so
  an old version can always be opened again.
- **Short-lived branches** — every new piece of work gets its own branch,
  created from `main`, with a name that says what it is for:
  - `feature/...` for a new feature, for example `feature/add-container-check`
  - `fix/...` for a bug fix, for example `fix/save-button-stuck`

## The steps for every change

1. Create a branch from `main` with a clear name.
2. Do the work on that branch, and test it.
3. Commit the work (see the commit message rules below).
4. Open a **pull request** to merge the branch into `main`.
5. Check the pull request, then merge it.
6. Delete the short-lived branch after merging. The `main` and
   `release/...` branches are never deleted.

## Version numbers

We use simple version numbers: **MAJOR.MINOR**

- The MAJOR number goes up for a big new version (3 → 4).
- The MINOR number goes up for a small improvement or fix (3.0 → 3.1).

When a big version is finished, we make a `release/version-X` branch from
`main` and write what changed in `CHANGELOG.md`.

## Commit messages — plain, natural language

Commit messages are written in simple, natural sentences that anyone can
understand. A good message completes the sentence "This commit will…":

- ✅ "Add a container fit check so over-full bookings are warned early"
- ✅ "Fix the save button getting stuck when a PO is saved twice"
- ❌ "v3 stuff"
- ❌ "fix: misc updates"

Rules: one change per commit, say what changed and why, keep the first line
short, and do not use codes or abbreviations that only a programmer would
understand.
