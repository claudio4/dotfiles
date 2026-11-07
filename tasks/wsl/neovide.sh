#!/bin/bash

temp_file=$(mktemp -t neovide-env-XXXXXXXXXX.sh)

{
	echo '#!/bin/bash'
	# Recreate the current environment. `export -p` quotes every value so bash
	# reads it back unchanged. Read-only variables are skipped because bash
	# refuses to redefine them.
	export -p | grep -v '^declare -[a-zA-Z]*r'
	# Neovide passes its own arguments (such as --embed). The files given to
	# this script are appended, quoted, so they don't have to survive the trip
	# through PowerShell and the Windows command line.
	printf 'exec nvim "$@"'
	[ $# -gt 0 ] && printf ' %q' "$@"
	echo
} >>"$temp_file"
chmod +x "$temp_file"

neovideDir="$(wslpath -w "$(dirname "$(which neovide.exe)")")"
powershell.exe "Start-Process -FilePath \"$neovideDir\\neovide.exe\"  -ArgumentList \"--wsl --neovim-bin $temp_file\""
sleep 3 && rm "$temp_file" &
