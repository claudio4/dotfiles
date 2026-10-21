import workstation from "profiles/workstation";
import braveBrowser from "tasks/brave-browser/brave-browser";
import usefulDirs from "tasks/useful-dirs/useful-dirs";
import zed from "tasks/zed/zed";
import zsh from "tasks/zsh/zsh";

const profile = workstation.clone({
  name: "C70Cl4",
  description: "Profile for my Linux desktop",
});

// Remove tasks not needed on this desktop
profile.removeTask("wsl");
profile.removeTask("rust");
profile.removeTask("homebrew");

// Add desktop-specific tasks (vim and core tools are inherited from workstation)
profile.addTask(zed, braveBrowser, usefulDirs);

// We use fish instead
zsh.options.setDefaultShell = false;

usefulDirs.options.isDesktop = true;

export default profile;
