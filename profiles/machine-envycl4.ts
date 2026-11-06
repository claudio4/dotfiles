import workstation from "profiles/workstation";
import { isDistro } from "internal/utils";
import braveBrowser from "tasks/brave-browser/brave-browser";
import homebrew from "tasks/homebrew/homebrew";
import usefulDirs from "tasks/useful-dirs/useful-dirs";
import zed from "tasks/zed/zed";
import zsh from "tasks/zsh/zsh";

const profile = workstation.clone({
  name: "EnvyCl4",
  description: "Profile for my Linux Laptop",
  options: {
    /** Create dev and scratchpad under ~/Documents */
    isDesktop: true,
    /** Make zsh the login shell (I use fish instead) */
    zshAsDefaultShell: false,
    /**
     * Install packages with Homebrew instead of the system package manager.
     * Off on Arch: its repos have all the packages I need, so we avoid
     * compiling some Homebrew packages.
     */
    brewAsDefaultPackageManager: !(await isDistro("arch")),
  },
  configure(o) {
    usefulDirs.options.isDesktop = o.isDesktop;
    zsh.options.setDefaultShell = o.zshAsDefaultShell;
    homebrew.options.shouldOverride = o.brewAsDefaultPackageManager;
  },
});

// EnvyCl4 is a bare-metal Linux laptop, so WSL and rust tasks are omitted
profile.removeTask("wsl");
profile.removeTask("rust");

profile.addTask(zed, braveBrowser, usefulDirs);

export default profile;
