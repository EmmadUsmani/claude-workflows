---
name: mac-cleanup
description: Free up disk space on a Mac without losing anything that matters - a read-only scan of what is big, a keep/delete list with sizes and reasons, deletion only of the groups the user approves, then a check of how much space really came back. Flags what may be the only copy (backups, unpushed git work, Docker volumes) and never offers paths on the user's keep list. Use for "free up space on my Mac", "my disk is almost full", "what's taking up all my storage", "clean up my Downloads", "can I delete these old worktrees / node_modules / Docker images", "we need 50 GB for this build". NOT for a broken dev stack (dev-doctor), creating or removing one worktree as part of other work (worktree-create), or non-Mac machines.
argument-hint: "[space needed, e.g. 50GB] [folder ...]"
---

# Mac cleanup

Scan, propose, wait, delete, measure. macOS only.

## Hard rules

- **Delete nothing before the user approves the list.** "Free up space" asks for the list. Approval
  covers the groups they named, not things found later.
- **`<cleanup_keep>` is off limits**: those paths, everything inside them, and any folder that
  contains one. If something else inside such a folder should go, name that exact subfolder.
- **An only copy is never a routine deletion.** Backups, exports, photos, recordings, databases,
  Docker volumes, save files and git work that exists nowhere else go in their own group, with what
  would be lost.
- **Look before listing.** Open the folder, read a README, check what made it and whether something
  uses it. A name and a size are not a reason. If you cannot tell, say so and recommend keeping it.
- Only touch what the approval names, by full path. No wildcards at the top of a tree, no `sudo`, no
  disk or cleaner app the user did not ask for.
- Never read other apps' private data (`~/Library/Containers`, Mail, Messages, Photos). The scan
  leaves them out, so report them as not measured.

## 1. Scan

`scripts/scan.js` is in this skill's folder. It changes nothing. A home folder with a few million
files takes one to two minutes, so run it in the background.

```bash
node <this skill>/scripts/scan.js --keep "<cleanup_keep>" --json <scratch dir>/scan.json
node <this skill>/scripts/scan.js ~/Downloads --min 50        # one folder, smaller things too
```

Leave `--keep` out when `<cleanup_keep>` is not set. Folders and files under 500 MB are hidden by
default; for a small target or a small folder, lower `--min`. The lists overlap: a folder and the big files in
it both appear, so never add up lines. `[maybe an only copy]` comes from the name alone, and its
absence proves nothing.

What the scan cannot see:

- **Docker** is measured only when it is running. Do not start it just for this without saying so.
- **Sizes are upper limits.** APFS copies and hard links share space (pnpm's store, cloned folders),
  and local Time Machine snapshots can hold deleted files for about a day.
- **"Nothing unsaved" is about git only.** Ignored files, such as a local database or `.env`, are lost
  with the folder.

## 2. Check the candidates

| Candidate | Check before proposing | Clean up with |
|---|---|---|
| Caches | Is the tool in the middle of something? | The tool's own command: `brew cleanup -s`, `npm cache clean --force`, `pnpm store prune`, `go clean -modcache`, `uv cache clean` |
| `node_modules`, `.venv`, `target` | Is there a lockfile, or declared dependencies, to rebuild it from? If not, it is group C. Is a server or test running from it? For a project in use this week, say that the next start needs an install | Delete the folder |
| Git worktrees | No uncommitted or unpushed work, ignored files, or session using it | `git worktree remove <path>`. A refusal is an answer: never add `--force` |
| Repositories | Everything pushed, no stash, remote still exists | Usually keep; the rebuilt folders inside are the win |
| Docker images, build cache | Which containers, even stopped, use them | `docker image rm <id>`, `docker builder prune` |
| Docker volumes | They are data. What is inside? | Only by name. Never `docker system prune --volumes` |
| Archives next to their folder | Compare the names and sizes inside with the folder | Delete the archive |
| Probable copies | Full compare with `cmp`; which one do apps point to? | Delete the other one |
| Installers (`.dmg`, `.pkg`) | App installed? Still downloadable? If you cannot tell what it is, keep it | Delete |
| Big single files | `stat -f %l <file>` above 1 means another name for the same data exists: deleting one frees nothing | By case |
| Xcode | Which simulators and device versions are in use | `xcrun simctl delete unavailable` |
| Big apps, app data | Is it used? Does the app offer a way to do it? | Inside the app |
| Media, documents, games | The user's call. List, no recommendation | Per item |

Use `lsof +D <folder>` for a folder that may be in use. On a very large tree it is slow; check
running processes' folders instead.

If this session made large files earlier (downloads, build output), list them as their own group.

## 3. Propose

Start with free space now, the target if there is one, and what the safe groups add up to. Then one
table, biggest first inside each group:

| | Group | Contents |
|---|---|---|
| **A** | Safe, made again by itself | caches, build output |
| **B** | Safe, checked | extracted archives, installers, exact copies, finished worktrees |
| **C** | Your call | big things that work but may not be wanted |
| **D** | Recommend keeping | possible only copies, unsaved work, and why |

Number the rows (A1, C2) so single items can be picked. Each row: size, what it is in plain words,
path, last change, what deleting it costs ("next install takes a few minutes"). If the paths are
long, name the common folder once above the table. Leave out empty groups and anything small. Do not
pad the list to reach the target: if the safe groups are not enough, say so and suggest moving things
from C to another drive.

End with one question naming the groups you recommend. Use the letters so the user can
answer "A, B and C2".

## 4. Delete

1. Note free space (`df -k ~`).
2. Check each path again right before deleting it: it still exists, is not a link to somewhere else,
   is outside `<cleanup_keep>`, and nothing changed in it since the scan
   (`find <path> -newer <scan.json>`).
3. Use the tool's own command where there is one. Otherwise `rm -rf -- "<full path>"`, one listed
   path at a time. For anything from group C, ask whether the Trash is better: it can be undone, but
   frees nothing until emptied.
4. If something fails or looks different from the list, skip it and report it. No force, no wider delete.

## 5. Report

Free space before and after, measured, not added up. Then what was deleted, what was skipped and why.
If less came back than expected, look at `tmutil listlocalsnapshots /` and say it may still follow; do
not delete snapshots unasked.

If the user said "never delete that", offer to add the path to `cleanup_keep` in their settings.
