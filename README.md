# Submodule Dashboard

A small local web app for browsing every git repo/submodule under a root
folder, seeing their current branch/commit at a glance, grouping them
(by remote host or your own rules), and switching branches or commits
from the browser.

It runs entirely on your machine — the server shells out to `git` in the
real repos on disk, there's no remote service involved.

## Setup

### Locally with Node

```
npm install
npm start
```

Then open **http://localhost:4287** (override the port with `PORT=1234 npm start`).

### With Podman (no local Node needed)

Build the image once:

```
podman build -t submodule-dashboard .
```

Run it, bind-mounting the folder you want to browse (read-write, since
checkout/reset actions need to modify it) and a folder for persisted
config:

```
podman run -d --name submodule-dashboard \
  -p 4287:4287 \
  -v /path/to/your/repos:/repos:Z \
  -v /path/to/config/storage:/data:Z \
  submodule-dashboard
```

Then open **http://localhost:4287** and set the root folder to `/repos`
(the path *inside* the container, not the host path). The `:Z` suffix
relabels the volumes for SELinux; drop it if your system doesn't use
SELinux. `data/config.json` (root path + grouping rules) persists in the
`/data` volume across container restarts/upgrades.

#### Why you need to do this, and how to point it at the right folder

The container has its own isolated filesystem — it can't see anything on
your machine by default, including the repos you want to browse. `-v
/path/to/your/repos:/repos:Z` bind-mounts a folder from your machine
into the container at `/repos`, so reads/writes to `/repos` inside the
container go straight to `/path/to/your/repos` on your host. That's the
*only* way to hand the container access to your filesystem — there's no
picker or path input on the host side, only the in-container path you
then type into the dashboard's "root folder" field.

A couple of things follow from that:

- **The host path (left of the `:`) must actually contain your repos.**
  Point it at whatever folder you'd have typed into the dashboard if you
  were running it locally with Node — e.g. `-v
  /home/lewis/Code:/repos:Z` if `/home/lewis/Code` is the parent folder
  holding all your project checkouts (that's what was used to smoke-test
  this setup). If your repos are scattered across unrelated folders,
  mount their common parent, or add multiple `-v` mounts (e.g. `-v
  /home/lewis/work:/repos/work:Z -v /home/lewis/oss:/repos/oss:Z`) and
  set the dashboard's root to `/repos` so it sees both.
- **The container-side path (right of the `:`) is what you type into
  the UI.** It doesn't need to be `/repos` — it's just a mount point
  inside the container's filesystem — but whatever you pick there is
  what goes in the "root folder" box, not the host path.
- **The mount is fixed for the life of the container.** If you later
  want to browse a different folder (or an additional one), you can't
  just change it in the UI — the container can only see what was
  mounted when it was started. Stop and remove the container, then
  `podman run` again with the new `-v` path(s):
  ```
  podman rm -f submodule-dashboard
  podman run -d --name submodule-dashboard \
    -p 4287:4287 \
    -v /new/host/path:/repos:Z \
    -v /path/to/config/storage:/data:Z \
    submodule-dashboard
  ```
- **Mount it read-write** (the default — don't add `:ro`). "Update to
  latest" and branch/commit checkout need to write to the repos, so a
  read-only mount will make those actions fail.
- **Symlinks that point outside the mounted folder won't resolve.** The
  container only has access to what's inside the bind mount, so a
  symlink under `/repos` that targets something outside
  `/path/to/your/repos` on the host will be broken from the container's
  point of view.

To stop/remove it:

```
podman stop submodule-dashboard && podman rm submodule-dashboard
```

To rebuild after pulling changes:

```
podman build -t submodule-dashboard . && podman restart submodule-dashboard
```

(after a rebuild you'll need to `podman rm -f` and re-`run` instead of
`restart`, since the image changed)

## Using it

1. **Set a root folder** — the absolute path to a directory that contains
   one or more git repos, at any depth, with or without submodules
   (e.g. the parent folder of a project, or the project itself if it has
   submodules). Click **Set**.
2. **Rescan** re-walks the folder tree and refreshes every repo's status.
   It's read-only and safe to click any time.
   Repos that contain the listed submodules are hidden by default; tick
   **Show parent repos** to list them too.
3. Each repo row shows:
   - `repo` / `submodule` badge, and a status dot (green = clean,
     amber = uncommitted changes, red = an error, a detached HEAD on a
     plain repo, or a submodule whose working copy is not at the commit
     the superproject records)
   - a branch dropdown — opening it fetches the local **and** remote
     branch list from that repo; picking one checks it out (creating a
     local tracking branch automatically if it only exists on the remote)
   - the current short commit hash, with a copy button
   - **Fetch** — runs `git fetch --all --prune` on just that repo, so new
     remote branches show up in the dropdown
   - a commit box — paste any commit hash and click **Checkout** to put
     that repo at that exact commit
   - **Update to latest** — fetches, then force-resets the repo to the
     tip of its branch on the remote. This is destructive on purpose
     (it's meant for "make this submodule match upstream", not for
     preserving local work) — it'll ask you to confirm first.

   **Submodules are described by what the superproject has stored, not
   by the local checkout.** A submodule checkout is almost always a
   detached HEAD, so that's not useful information; instead the row shows:
   - the **branch** from `submodule.<name>.branch` in the superproject's
     `.gitmodules`, or the remote's default branch (marked
     `(remote default)`) when none is set — that's what `git submodule
     update --remote` tracks
   - the **commit** recorded as the gitlink in the superproject's index
     (a `staged` badge appears if it differs from the superproject's
     HEAD, i.e. a new pointer is staged but not committed yet)
   - a red `working copy: …` line if what's actually checked out differs
     from the recorded commit
   - a red `.gitmodules has: …` line if the submodule's own remote URL
     (the one shown, and used for fetching) differs from the URL in
     `.gitmodules`; `git submodule sync` in the superproject adopts the
     `.gitmodules` one

   Actions on a submodule keep the superproject in step:
   - picking a branch checks it out in the submodule, writes it to
     `.gitmodules` (`git submodule set-branch`), and stages both the
     `.gitmodules` change and the new gitlink in the superproject
   - **Checkout** of a commit stages the new gitlink
   - **Update to latest** moves the submodule to the tip of its
     *recorded* branch (it works from a detached HEAD) and stages the new
     gitlink

   Nothing is ever committed in the superproject — review with
   `git status` there and commit when you're happy.
4. **Bulk actions** — tick repos individually, by group header, or with
   **Select all**, then use the bar at the top to switch them all to a
   branch or **Update to latest**. Repos are processed one at a time, so
   keep the tab open until it finishes. Failures (including repos that
   don't have the branch) are skipped and listed at the end. Only branches
   known as of each repo's last fetch can be switched to.
5. **Grouping rules** (top right) — define your own grouping instead of
   the default "group by remote host". Each rule matches either the
   **remote URL**, the repo's **path** (relative to your root) or its
   **branch** (the one shown in the row; detached repos never match)
   against a regex, and assigns a group name. Rules are checked in order, top to
   bottom; the first match wins. Anything that matches nothing falls
   back to its remote's hostname (e.g. `github.com`), or `No remote` if
   it has none. Use the ↑/↓ buttons to reorder. Rules and your root path
   are saved to `data/config.json` so they persist across restarts.

## Notes / limitations

- This is meant to be run locally by one person against their own
  filesystem — there's no auth, and the server can execute git commands
  in any path under the root you point it at. Don't expose it to a
  network you don't trust. When running via Podman, that means don't
  publish the port beyond `127.0.0.1` on a shared or untrusted host.
- "Update to latest" force-resets to the remote branch tip, which
  discards local commits and uncommitted changes in that repo. That's
  intentional for a submodule-pinning workflow, but worth knowing before
  you click it on a repo you're actively working in.
- A submodule's superproject is found with `git rev-parse
  --show-superproject-working-tree`, so it's fine for the superproject to
  sit outside the configured root (e.g. when the root *is* the
  submodule) — the recorded state is still read from, and staged into,
  the real superproject.
- Symlinked directories are not followed while scanning, to avoid
  infinite loops.
- To change where `data/config.json` lives, set `DASHBOARD_DATA_DIR`
  before starting the server.
