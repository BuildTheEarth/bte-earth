package net.buildtheearth.earth.plugin;

import com.earth2me.essentials.IEssentials;
import org.bukkit.Location;
import org.bukkit.plugin.Plugin;

import java.util.*;

/** The warps of EssentialsX. Only load this class if that plugin is there. */
final class EssentialsWarps implements WarpSource {
    private final IEssentials essentials;

    EssentialsWarps(Plugin plugin) {
        this.essentials = (IEssentials) plugin;
    }

    @Override
    public String id() {
        return "essentials";
    }

    @Override
    public List<Warp> warps() {
        List<Warp> out = new ArrayList<>();
        for (String name : essentials.getWarps().getList()) {
            Location at;
            try {
                at = essentials.getWarps().getWarp(name);
            } catch (Exception e) {
                continue; // its world is gone or not loaded
            }
            out.add(new Warp(name, "/warp " + name, at));
        }
        return out;
    }
}
