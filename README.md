# Dotfiles

My dotfiles, along with the programs and tools I use every day. One command
gets a machine from a fresh install to ready to work: it installs what's
missing, links or renders the config files and sets up the shells and editors.

It's a small TypeScript program run with [Bun](https://bun.sh). Each piece of
setup is a **task** (fish, tmux, Go, …), and a **profile** picks the tasks for
a kind of machine. Tasks are idempotent, so running a profile again only
changes what is out of date.

> Earlier versions used Chezmoi and later Ansible. Those live on the `v1` and `v2` branches respectively.

## Install

The bootstrap script clones this repository into `~/dev/claudio4/dotfiles`
(or updates it), downloads Bun if it isn't installed, and runs the installer:

```bash
bash <(curl -fsSL https://cl4.es/env.sh)
```

Arguments are passed on to the installer, so you can choose a profile and
enable sudo in the same line:

```bash
bash <(curl -fsSL https://cl4.es/env.sh) -p server -s
```

`cl4.es/env.sh` redirects to [`install.sh`](install.sh) in this repository;
the raw GitHub link works just as well.

From an existing checkout, run `./install.sh` (or `bun install.ts` if Bun is
installed) with the same arguments.

The bootstrap script reads these environment variables:

| Variable | Default | |
|---|---|---|
| `DOTFILES_DIR` | `~/dev/claudio4/dotfiles` | Where to clone the repository |
| `DOTFILES_BRANCH` | `v3` | Branch to clone and update |
| `DOTFILES_REPO` | this repository | Repository to clone |
| `DOTFILES_ARGS` | | Extra arguments for the installer |

## Usage

```
bun install.ts [OPTIONS] [PROFILE]
```

Without a profile, the installer uses `machine-<hostname>` (for example
`machine-c70cl4`), so each of my machines picks its own profile automatically.

| Option | |
|---|---|
| `-p, --profile <NAME>` | Profile to run |
| `-s, --sudo` | Allow steps that need root (installing packages, changing the login shell, …) |
| `-S, --sudo-password <PASS>` | Sudo password, checked once at startup (also enables sudo) |
| `--disable-package-manager` | Don't install packages; list the ones to install by hand at the end |
| `-d, --disable <TASK>` | Skip a task (repeatable) |
| `-P, --profile-option <KEY=VALUE>` | Set a profile option, such as `-P zshAsDefaultShell=false` |
| `-T, --task-option <TASK.KEY=VALUE>` | Set a task option |
| `-h, --help` | Show the help |

The same settings can come from the environment: `DOTFILES_PROFILE`,
`DOTFILES_ENABLE_SUDO`, `DOTFILES_SUDO_PASSWORD`,
`DOTFILES_DISABLE_PACKAGE_MANAGER` and `DOTFILES_DISABLE_TASKS`
(comma-separated).

Without `--sudo`, tasks still do everything that doesn't need root, so a run
on a machine that already has its packages works without a password.

## Profiles

| Profile | For |
|---|---|
| `workstation` | The base for my workstations: shells, editors, Git, Go, Rust, Homebrew, WSL integration (only on WSL) |
| `machine-c70cl4` | My Linux desktop: `workstation` plus Zed and Brave, without Homebrew, Rust and WSL |
| `machine-envycl4` | My Linux laptop: `workstation` plus Zed and Brave, without Rust and WSL |
| `phone` | Termux on my phone |
| `server` | Servers: zsh (as the login shell), tmux, vim and the command-line tools |

A profile is a file in `profiles/` that adds tasks to a `Profile`, or clones
another profile and adjusts it. Options declared in a profile can be changed
with `-P`.

## Tasks

| Task | Does |
|---|---|
| `basic-tools` | Installs curl and tmux |
| `modern-utils` | Installs bat, fzf, zoxide, ripgrep and eza |
| `build-essentials` | Installs the compiler toolchain |
| `git` | Installs Git and its config |
| `bash` | Writes `.bashrc`; interactive sessions hand over to fish when it's installed |
| `fish` | Installs fish, its config and plugins (Fisher) |
| `zsh` | Installs zsh, Oh My Zsh, Powerlevel10k and the config; can make zsh the login shell |
| `tmux` | Installs tmux, its config and `tb.sh` |
| `vim` | Installs Vim, its config and plugins |
| `neovim` | Installs Neovim and [my config](https://github.com/claudio4/nvim-config) |
| `go` | Installs Go and sets up `GOPATH` for every shell |
| `rust` | Installs rustup and a toolchain |
| `homebrew` | Installs Homebrew, and can make it the default package manager |
| `useful-dirs` | Creates `dev/claudio4` and `scratchpad` (under `~/Documents` on desktops) and `~/.local/bin` |
| `zed` | Installs Zed and links its config |
| `brave-browser` | Installs Brave and applies its policies |
| `wsl` | WSL integration: the Windows SSH agent and Neovide |

Each task lives in `tasks/<id>/<id>.ts`, next to the files it installs.

## Development

```bash
bun install        # type definitions and TypeScript
bun run check      # type-check, then run the tests
```

The tests are in `internal/tests`. To try a profile on another distribution,
build one of the images in `demo-containers/` and run the installer from a
read-only mount of the repository:

```bash
podman build -t dotfiles-demo-debian demo-containers/debian
podman run --rm -it --userns=keep-id -v "$PWD":/work/dotfiles:ro dotfiles-demo-debian \
  bun /work/dotfiles/install.ts -p server -s
```

There are images for Arch, Debian, Fedora, openSUSE and Termux.
