import { Profile } from "internal/profile";
import basicTools from "tasks/basic-tools/basic-tools";
import modernUtils from "tasks/modern-utils/modern-utils";
import tmux from "tasks/tmux/tmux";
import vim from "tasks/vim/vim";
import zsh from "tasks/zsh/zsh";

/** Port of v2's server.yml: a light shell environment for servers. */
const profile = new Profile({
  name: "Server",
  description: "A light shell environment for servers: zsh, tmux and vim",
  options: {
    /** Make zsh the login shell (needs --sudo) */
    zshAsDefaultShell: true,
  },
  configure(o) {
    zsh.options.setDefaultShell = o.zshAsDefaultShell;
  },
});

profile.addTask(basicTools, modernUtils, zsh, tmux, vim);

export default profile;
