#!/bin/bash

if [ -z "$TMUX" ]; then
  SESSION=$(basename "$PWD" | tr . - | tr ' ' - | tr ':' - | tr '[:upper:]' '[:lower:]')
else
  SESSION="$(tmux display-message -p '#S')"
fi

# The command reaches bash as real arguments, so nothing gets re-parsed and it
# doesn't matter which shell tmux's default-shell is. A single argument is a
# command line (tb.sh 'make && make test'), the same convention tmux itself uses.
SCRIPT='
if [ "$#" -eq 1 ]; then
  eval "$1"
else
  "$@"
fi
tmux display-message "$0 has finished."
read -n 1 -srp "Press any key to exit..."
'
LABEL="$1 in $SESSION"

if ! tmux has-session "-t=$SESSION" 2> /dev/null; then
  tmux new-session -d -s "$SESSION" -c "$PWD" bash -c "$SCRIPT" "$LABEL" "$@"
else
  tmux new-window -d -t "$SESSION:" -n "Background $1" bash -c "$SCRIPT" "$LABEL" "$@"
fi
