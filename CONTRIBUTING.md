# Contributing

Thanks for helping out! If you are unsure about anything, ask on [Discord](https://discord.gg/ck8ykqgyu5) first. To run the code, see [development](docs/development.md).

## Issues

Use the issue forms. New issues get `needs-triage`. To work on one, comment or assign yourself, so others know it is taken.

| Label             | Meaning                                                |
| ----------------- | ------------------------------------------------------ |
| `needs-info`      | Waiting for the reporter                               |
| `ready-for-agent` | Fully described; can be picked up by a person or an AI |
| `ready-for-human` | Needs a person                                         |
| `wontfix`         | Will not be done, with the reason                      |

## Branches and commits

- `main` is always releasable. Make a short-lived branch from it, such as `fix/camera-underground`.
- We use [Conventional Commits](https://www.conventionalcommits.org) with an emoji, like the other BuildTheEarth repositories:

  ```
  type(scope): emoji description
  ```

- **type**: `feat` ⭐, `fix` 🐛, `perf` ⚡, `refactor` ♻️, `docs` 📝, `style` 🎨, `test` ✅, `ci` 💚, `chore` 🔧
- **scope**: `frontend`, `api`, `plugin`, `receiver`, `converter`, the name of a package, `tools`, or `mono` for several
- Example: `feat(plugin): ⭐ Show warps of EssentialsX`

## Pull requests

1. Keep it to one thing, and open it as a draft while you're still working on it.
2. Fill in the template. Say how a reviewer can check it, with a screenshot of anything that can be seen.
3. CI must pass. It checks formatting, types, tests and the images.
4. We merge with **Squash and merge**, so a pull request becomes one commit with its title. That is why the title has to be a conventional commit too.

Titles of commits end up in the release notes, so write them for the people who use that part.

## Code style

- `npm run format` formats everything, Java included (which needs Java 25).
- Comments say why, or what a unit or a number means. Not what the code already says.
- Write names and texts in plain English. Many readers and builders are not native speakers.
- Prefer a few lines of our own over a new dependency. `packages/sync` has none on purpose.

## Never commit

- Files from Mojang: the client, textures or skins.
- Worlds, tokens, passwords and addresses of private servers. `data/` and `.env` are ignored by Git.

## AI agents

They are welcome, as long as a person stays responsible for the result. Their rules are in [AGENTS.md](AGENTS.md).

## Releases

Merging changes nothing for running maps. A maintainer publishes a version with **Actions → Release → Run workflow**, which also writes a [release](../../releases) with the changes to that part.

Each part has its own version, and is only released when it changed:

| Part        | What people get | Made from                                                 |
| ----------- | --------------- | --------------------------------------------------------- |
| `frontend`  | image           | `apps/frontend`, `apps/api`, `tools/setup`                |
| `receiver`  | image           | `apps/receiver`, `packages`, `gradle/libs.versions.toml`  |
| `converter` | image           | `apps/converter`, `packages`, `gradle/libs.versions.toml` |
| `plugin`    | `BteEarth.jar`  | `apps/plugin`, `packages/sync`                            |

Versions are plain numbers such as `1.2.3` and follow [Semantic Versioning](https://semver.org). Only the Git tag has the name of the part in front, as in `converter-1.2.3`, because a tag can exist only once.

| Change                                                                                                             | Until 1.0.0 | After     |
| ------------------------------------------------------------------------------------------------------------------ | ----------- | --------- |
| Something needs work by hand, or another part has to be updated too. Explain it in [upgrading](docs/upgrading.md). | 0.**4**.0   | **1**.0.0 |
| Something new                                                                                                      | 0.**4**.0   | 1.**2**.0 |
| Fixes                                                                                                              | 0.4.**1**   | 1.2.**3** |

People don't update all parts at once. So unless [upgrading](docs/upgrading.md) says otherwise, a new version must work with the versions of the other parts that are in use. Think of the database (`schema.sql`), the format of the tiles and what plugins send.

Try something risky first as a pre-release, such as `1.2.0-rc.1`. It never becomes `latest`.

## Security

See [SECURITY.md](SECURITY.md). Don't report vulnerabilities in public issues.
