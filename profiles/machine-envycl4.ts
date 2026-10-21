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
});

// EnvyCl4 is a bare-metal Linux laptop, so WSL and rust tasks are omitted
profile.removeTask("wsl");
profile.removeTask("rust");

profile.addTask(zed, braveBrowser, usefulDirs);

// Arch has all package I need in its repos and by using those we avoid having to compile
//  some  homebrew packages.
homebrew.options.shouldOverride = !(await isDistro("arch"));

// We use fish instead
zsh.options.setDefaultShell = false;

usefulDirs.options.isDesktop = true;

export default profile;
