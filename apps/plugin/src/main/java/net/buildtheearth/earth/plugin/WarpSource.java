package net.buildtheearth.earth.plugin;

import org.bukkit.Location;

import java.util.List;

/** Something on this server that has warps, such as another plugin. To add one, implement this and list it in {@link WarpReporter#find}. */
interface WarpSource {
    /** @param command what players type to get there, such as "/warp station" */
    record Warp(String name, String command, Location at) {}

    /** A short lower-case word that tells the map where warps come from. */
    String id();

    /** Everything there is now, also in worlds that are not on the map. Called on the main thread, about once a minute. */
    List<Warp> warps() throws Exception;
}
