function svim --wraps=vim --description 'Executes vim with sudo privileges while loading user config'
    sudo -E vim $argv;
end
