################################################################################
#                       T E R M I N A L   A L I A S E S                        #
################################################################################

# System
# alias reload_bspwm="~/.config/bspwm/bspwmrc 2>&1 1>/dev/null"
# alias reload_qtile="qtile cmd-obj -o cmd -f reload_config"
# alias restart_nm="sudo systemctl restart NetworkManager.service"
# alias restart_qtile="qtile cmd-obj -o cmd -f restart"
alias abspath="readlink -f"
alias du_sort="du -sh * 2>/dev/null | sort -rh"
alias o="xdg-open·&>/dev/null"
alias open="xdg-open &>/dev/null"
alias please='sudo $(history -p !!)'

## Misc
# alias bar='lemonbar -b -g x20 -p'
# alias gitlab_run_job="gitlab-runner exec docker"
# alias graphic_card_in_use="glxinfo|egrep \"OpenGL vendor|OpenGL renderer*\""
# alias myip="wget http://ipecho.net/plain -O - -q ; echo"
# alias pacman='pacman --color=auto'
# alias plantuml_render="java -jar $HOME/.local/bin/plantuml.jar"
# alias sp="spotify"
# alias spotify="cht Spotify; ncspot"
# alias walr="wal -R -o ~/.config/wal/reload_services.sh"
alias center_tmux="tmux split-window -h \; split-window -h \; swap-pane -s 1 -t 2 \; resize-pane -t1 -x 75 \; resize-pane -t3 -x 75 \; select-pane -t 2"
alias d="docker"
alias dgit='git -c interactive.diffFilter= -c core.pager=less'
alias dmesg='dmesg --color=auto --reltime --human --nopager --decode'
alias docker_clean="docker system prune -a"
alias docker_multiarch="docker run --rm --privileged multiarch/qemu-user-static --reset -p yes -c yes"
alias free='free -mht'
alias gp="git pull"
alias grep='grep --color=auto'
alias ls='ls --color=auto --human-readable'
alias p="podman"
alias pc="podman container"
alias pcode="poetry run code ."
alias pi="podman image"
alias pr="poetry run"
alias prf="poetry run tox -e fmt"
alias q="exit"
alias r="reset"
alias t="tmux"
alias today="date +%d/%m/%y"
alias tree='tree --dirsfirst -C'
alias weather="curl wttr.in/~Granada"
alias docker_multiarch="docker run --privileged --rm tonistiigi/binfmt --install all"
alias goxrel="make -C ~/g/programs/goxel/ luvrel"
alias bat="batcat"
alias logout_user="pkill -u $USER"
