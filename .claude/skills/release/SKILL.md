---
name: release
description: Publish a new version of BTE Earth, with the images and the plugin. Use only when the user asks for a release.
---

# Publish a release

1. **Look at what changed** since the last release, and choose the number by the table under "Releases" in `CONTRIBUTING.md`.

   ```bash
   git fetch --tags && git log --oneline "$(git describe --tags --abbrev=0 origin/main)..origin/main"
   ```

2. **Check that CI passed** on the newest commit of `main`.
3. **Ask the user to confirm** the number, unless they gave it.
4. **Start it:**

   ```bash
   gh workflow run release.yml --ref main -f version=X.Y.Z
   ```

5. **Wait until it is done.** If a job failed, nothing was published: fix the cause and use the same number again.
6. **Improve the notes** on the release page if servers need work by hand, or if plugins have to be updated.
7. **Tell the user** the number, what changed for visitors and teams, and how to update (`docs/self-hosting.md`).
