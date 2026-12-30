# The plugin for build teams

`BteEarth.jar` sends what your team builds to the map, together with the players and warps on your server. After setting it up, you don't have to do anything.

## Install

You need a Paper or Folia server on Minecraft 1.21 or newer, and a token from the BTE staff.

1. Put `BteEarth.jar` from the [latest release](../../../releases/latest/download/BteEarth.jar) in the `plugins` folder and restart the server.
2. Fill in the address, your token and your worlds in `plugins/BteEarth/config.yml`:

   ```yaml
   url: 'https://the-address-you-were-given'
   token: 'your-token'

   worlds:
     world: # the name of your world
       x: 0
       y: 0
       z: 0
   ```

   Keep the zeros for a normal BTE world. If your world is shifted or stacked, use your Terra+- offsets.

3. Run `/bteearth reload`, then `/bteearth` to see how far it is.

The first upload runs in the background and can take a while. After that, a change is usually on the map within a few minutes of the server saving it.

## Commands

| Command            | Who              | What it does                          |
| ------------------ | ---------------- | ------------------------------------- |
| `/bteearth hide`   | everyone         | Takes you off the map, on this server |
| `/bteearth show`   | everyone         | Puts you back on it                   |
| `/bteearth`        | `bteearth.admin` | Shows the status of the upload        |
| `/bteearth reload` | `bteearth.admin` | Reads `config.yml` again              |

Operators have `bteearth.admin` by default.

## What is sent

- **Only the worlds you list.** Of those, all chunks that were generated.
- **Never:** what is in chests and other containers, text on signs, command blocks, and entities. The plugin removes them before sending.
- **Players** in those worlds: name, skin and position, 10 seconds late. Vanished, invisible and spectating players are left out. Everyone is told about `/bteearth hide` the first time. Turn it off for the whole server with `players.show: false`.
- **Warps** of EssentialsX in those worlds. Everyone can see them on the map, also those that need a permission. Keep some off the map with `warps.hide`, or all of them with `warps.show: false`.

Overlapping worlds are fine: each piece of land shows the build of the team it belongs to.

## Will it slow down my server?

It reads the region files that the server saved, not the running world, and works in the background. It checks for changes every 60 seconds, uploads at most 2 MB/s and reads at most 20 MB/s. All of that can be changed in `config.yml`.

## If something is wrong

Run `/bteearth` first: it says what the problem is.

| Problem                       | What to do                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| The map cannot be reached     | Check `url`. The plugin keeps trying and sends everything you built in the meantime. |
| The map refuses the token     | Ask for a new one, and check that you copied all of it.                              |
| Builds are in the wrong place | The offsets under `worlds` are not those of Terra+-.                                 |
| A change does not appear      | Minecraft saves chunks about every 5 minutes. `save-all` does it now.                |
