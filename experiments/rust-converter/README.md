# The converter in Rust

An experiment: the whole converter (`worker/`) rewritten in Rust, to see how much faster it would be. It has no Java and no BlueMap in it: reading worlds, block models, textures, biome colours, liquids, heads, the map projection, the queue in the database and publishing are all here. The live map does not use it.

```bash
cargo build --release
target/release/converter WORLD OUT client.jar        # a whole world at once
target/release/converter serve client.jar            # the live queue, with the same settings as worker/
```

`ONCE=1` makes `serve` stop when nothing is waiting and print how long it took. `PACKER=zlib` packs files with zlib-rs instead of libdeflate.

## Speed

Through the real queue, on a machine with 4 cores, with flat test worlds of Brussels and 600 other cells on the map. Milliseconds per tile:

| Threads | Java, just started | Java, warmed up | Rust | Rust compared with warm Java |
|---|---|---|---|---|
| 4 | 47 | 36 and 40 | 26, 26 and 29 | 1.4x |
| 2 | 80 | 74 | 54 | 1.4x |
| 1 | not measured | 134 | 104 | 1.3x |

Java is the version of the pull request "Convert tiles faster". Before that it took 77 ms on 4 threads. Rust used 0.8 GB of memory, Java 3.5 to 6.3 GB when it was allowed 6 GB. Much of the time goes to waiting for memory, which is the same in both. Tiles full of random blocks gain more: 4 of them took 11.0 s in Java, just started, and 2.5 s in Rust.

## Is it the same map?

Compared with Java, both directly and through the queue:

- all 17,293 block states of the game's files (at most 300 for each kind with many parts) in 8 biomes: identical
- the test world, a world with heads, 1,024 tiles of Brussels, two overlapping worlds with team areas, and 8 worlds of random blocks, biomes, liquids and heads in the chunk formats of 1.13 to 26.4: identical meshes, colours, pictures and lists

Two differences:

- **Names of files.** Java's sine is not the same in the last digit, so places on Earth differ by up to 2 millionths of a millimetre, and with that most file names. Pictures are packed differently.
- **Liquids.** BlueMap's `BlockNeighborhood.set` ignores a move to a block that is a multiple of 8 blocks away in every direction, and Java then draws the previous liquid again. Rust does not have this mistake. The random worlds were compared with a copy of the Java converter in which it was fixed.

Not tested: a real team's world, a server that runs it for days, and chunks packed with LZ4.

## Licences

Parts are adapted from [BlueMap](https://github.com/BlueMap-Minecraft/BlueMap) and [Terra++](https://github.com/BuildTheEarth/terraplusplus), both MIT: see `assets/LICENSE-bluemap` and `assets/LICENSE-terraplusplus`. `assets/resourceExtensions.zip` is from BlueMap and `assets/conformal.lzma` from Terra++. Minecraft's own files are not included.
