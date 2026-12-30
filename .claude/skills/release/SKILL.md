---
name: release
description: Publish a new version of a part of BTE Earth, which are the frontend, receiver, converter and plugin. Use only when the user asks for a release.
---

# Publish a release

Every part has its own version. "Releases" in `CONTRIBUTING.md` lists what each is made from.

1. **Find the last version** of each part: the newest Git tag that starts with its name, such as `converter-1.2.3`. Before those, the images were at 0.3.19 and the plugin at 0.7.0, both in the tag `v0.3.19`.

   ```bash
   git fetch --tags && git tag --list '*-[0-9]*' --sort=-creatordate | head -20
   ```

2. **Look at what changed since then** in the folders of that part. Leave out parts without changes.

   ```bash
   git log --oneline plugin-1.2.3..origin/main -- apps/plugin packages/sync
   ```

3. **Choose the numbers** by the table in `CONTRIBUTING.md`. Never go to 1.0.0 unless the user says so. If something needs work by hand, check that `docs/upgrading.md` explains it.
4. **Check that CI passed** on the newest commit of `main`.
5. **Ask the user to confirm** the parts and numbers, unless they gave them.
6. **Start each release.** Take the receiver before the plugin.

   ```bash
   gh workflow run release.yml --ref main -f part=converter -f version=1.2.3
   ```

7. **Wait until it is done.** If it failed, there is no release: fix the cause and use the same number again.
8. **Tell the user** the numbers, what changed for visitors and teams, and how to update (`docs/self-hosting.md`).
