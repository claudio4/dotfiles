# Lazy loads zoxide

function z
    if not type -q zoxide
        echo "z: zoxide is not installed" >&2
        return 127
    end
    functions -e z
    zoxide init fish | source
    z $argv
end
