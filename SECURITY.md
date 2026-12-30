# Security

Please don't report security problems in public issues. Use GitHub's private reporting: the **Report a vulnerability** button in the repository's **Security** tab. If you can't see it, contact the BuildTheEarth staff on [Discord](https://go.buildtheearth.net/dc).

Only the latest release gets fixes.

## If a token leaks

The token of a Minecraft server only allows sending chunks, players and warps for that server. Replace it with `receiver add-server NAME`: the old one stops working at once. See [self-hosting](docs/self-hosting.md#team-servers).
