function cat --wraps=bat --description 'a cat clone with syntax highlighting and Git integration'
    if type -q bat
        bat --decorations never -P $argv
    else
        command cat $argv
    end
end
