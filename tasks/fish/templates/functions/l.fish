{%! if ($.eza) { %}
function l --wraps=eza
    if type -q eza
        eza -lah $argv
    else
        command ls -lah $argv
    end
end
{%! } else { %}
function l --wraps=ls
     ls -lah $argv;
end
{%! } %}
