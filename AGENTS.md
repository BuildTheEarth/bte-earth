# Instructions for AI agents

BTE Earth is a public 3D globe of what BuildTheEarth teams built in Minecraft. Read [docs/architecture.md](docs/architecture.md) before changing how parts work together: it also explains the words we use. People's rules in [CONTRIBUTING.md](CONTRIBUTING.md) apply to you too.

## Map of the code

| Path                                                          | What                                                                                                 |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `apps/frontend/src`                                           | The map. `globe/` planet and camera, `world/` builds, `ground/` background threads, `layers/`, `ui/` |
| `apps/api/src`                                                | Web server. `app.ts` has all addresses, `server.ts` starts it                                        |
| `apps/plugin`, `apps/receiver`, `apps/converter`              | Java: Paper plugin, upload service, converter                                                        |
| `packages/projection`, `packages/sync`, `packages/store`      | Shared Java code                                                                                     |
| `tools/setup`, `tools/dev`, `tools/checks`, `tools/testworld` | Scripts for servers and for development                                                              |

## Commands

```bash
npm ci                              # packages of all workspaces
npm run lint && npm run check       # formatting, ESLint, types
npm test                            # web server
npm run build                       # the page
./gradlew spotlessCheck test        # Java 25; set TEST_DATABASE_URL to an empty throwaway database, or tests are skipped
npm run format                      # fixes formatting everywhere
```

## Rules

- **Never commit files from Mojang**, or make them part of an image. The same goes for worlds, tokens and `data/`.
- **Tiles that look different** need a higher `RENDERER_VERSION` in `LiveConverter`, or maps keep the old ones.
- **Formats that two parts share** change together: `TileWriter.java` with `world/mesh.ts`, and the lists in `apps/api/src/roads.ts` with `layers/name-styles.ts` and `ground/roadpaint.ts`.
- **Old plugins must keep working** with a new upload service.
- **`packages/sync` and `apps/plugin` run in Minecraft servers** on Java 21: no dependencies, and nothing slow on the main thread.
- **`packages/projection`** is copied from Terra++. Don't clean it up.
- **`globe/soft.ts`** uses private parts of Cesium. Check it after an update.
- Only run load tests against a map on your own machine.
- Comments explain why, in plain English. No new dependency without a good reason.

## Before you say it works

Run the commands above for what you touched. For anything that can be seen, also open the page and look: use the `check-map` skill. Report what you ran and what you did not.

## Git

- Titles are conventional commits with an emoji, such as `fix(frontend): 🐛 Keep the camera above the ground`.
- Don't add yourself as author or co-author, and don't sign commits, pull requests or issues.
- One pull request per change, as a draft, with the template filled in. A person reviews and merges it, always with "Squash and merge".
- Never push to `main`, publish a release or delete a branch unless asked.
