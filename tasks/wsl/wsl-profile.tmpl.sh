export SSH_AUTH_SOCK="${XDG_RUNTIME_DIR:-$HOME/.local/state}/wsl2-ssh-pageant.sock"

{%! if (!$.systemd) { %}
if ! ss -a | grep -q "$SSH_AUTH_SOCK"; then
    rm -f "$SSH_AUTH_SOCK"
    npiperelay_bin="$HOME/.local/bin/npiperelay.exe"
    if test -x "$npiperelay_bin"; then
        (setsid nohup socat UNIX-LISTEN:"$SSH_AUTH_SOCK,fork" EXEC:"$npiperelay_bin -ei -s //./pipe/openssh-ssh-agent" >/dev/null 2>&1 &)
    else
        echo >&2 "WARNING: $npiperelay_bin is not executable."
    fi
    unset npiperelay_bin
fi
{%! } %}
