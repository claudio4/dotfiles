import workstation from "profiles/workstation";
import braveBrowser from "tasks/brave-browser/brave-browser";
import usefulDirs from "tasks/useful-dirs/useful-dirs";
import zed from "tasks/zed/zed";
import zsh from "tasks/zsh/zsh";

const profile = workstation.clone({
  name: "C70Cl4",
  description: "Profile for my Linux desktop",
  options: {
    /** Create dev and scratchpad under ~/Documents */
    isDesktop: true,
    /** Make zsh the login shell (I use fish instead) */
    zshAsDefaultShell: false,
  },
  configure(o) {
    usefulDirs.options.isDesktop = o.isDesktop;
    zsh.options.setDefaultShell = o.zshAsDefaultShell;
  },
});

// Remove tasks not needed on this desktop
profile.removeTask("wsl");
profile.removeTask("rust");
profile.removeTask("homebrew");

// Add desktop-specific tasks (vim and core tools are inherited from workstation)
profile.addTask(zed, braveBrowser, usefulDirs);

export default profile;
