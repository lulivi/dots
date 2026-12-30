#!/usr/bin/env bash
#
# ~/.bashrc
#

# prepend_paths_to_variable - Add items to a path-like variable
# Usage: prepend_paths_to_variable <path_var_name> <path_1> [<path_2> [...]]
prepend_paths_to_variable() {
    local path_variable_name="$1"
    eval path_variable_contents="\$$path_variable_name"
    shift 1

    for new_path in $*; do
        [[ $path_variable_contents == *$new_path* ]] && {
            printf '[WARNING] "%s" path already in $%s.\n' "$new_path" "$path_variable_name"
            continue
        }
        path_variable_contents="$new_path":$path_variable_contents
    done

    export "$path_variable_name"="$path_variable_contents"
}

# del_paths_from_variable - Remove items from a path-like variable
# Usage: del_paths_from_variable <path_var_name> <path_1> [<path_2> [...]]
del_paths_from_variable() {
    local path_variable_name="$1"
    eval path_variable_contents="\$$path_variable_name"
    shift 1

    for del_path in $*; do
        path_variable_contents="$(echo "$path_variable_contents" | sed -r "s#${del_path%/}/?:?##")"
    done

    # Export the cleaned variable
    export "$path_variable_name"="${path_variable_contents%:}"
}

# Define the common paths
prepend_paths_to_variable "PATH" \
    "$HOME/.local/bin" \
    "$HOME/.cargo/bin" \
    "$HOME/.screenlayout" \
    "$HOME/.opencode/bin" \
    "$HOME/bin" \
    "$HOME/.pyenv/versions/3.6.15/bin" \
    "$HOME/.pyenv/versions/3.11.17/bin" \
    "$HOME/.local/go/bin" \
    "$HOME/programs/groovy-5.1.4/bin"

# Load util shell scripts
for shell_script in "$HOME/.config/bash/"*.sh; do
    # shellcheck source=/dev/null
    if [ -r "$shell_script" ] && . "$shell_script"; then
        [[ $- == *i* ]] && printf 'Loading `%s`...\n' "$shell_script"
    else
        echo "Error $shell_script" >&2
    fi
done

#
# Check if running in interactive mode, if not, GTFO
#
[[ $- != *i* ]] && return

# Bash options
shopt -s checkwinsize
shopt -s expand_aliases
shopt -s histappend
shopt -s direxpand

# Shell options
set -o ignoreeof
set -o vi

# Unbind Ctrl+s and Ctrl+q
stty -ixon -ixoff

complete -cf sudo
xhost +local:root >/dev/null 2>&1


# Bash completions
[ -r /usr/share/bash-completion/bash_completion ] && {
    # shellcheck source=/dev/null
    . /usr/share/bash-completion/bash_completion
}

# Colourize ls output
if [[ -f ~/.dir_colors && -n "$(cat ~/.dir_colors)" ]]; then
    dircolors_file="$HOME/.dir_colors"
elif [[ -f /etc/DIR_COLORS && -n "$(cat /etc/DIR_COLORS)" ]]; then
    dircolors_file="/etc/DIR_COLORS"
fi
eval "$(dircolors -b ${dircolors_file})"
unset dircolors_file

# Theming
if [ -f "$HOME/.cache/wal/sequences" ]; then
    (cat "$HOME/.cache/wal/sequences" &)
fi

# SSH
eval "$(ssh-agent)"

bonsai() {
    local download_dir="$HOME/.cache/bonsai_repo"
    if [ ! -f "$download_dir/cbonsai" ]; then
        mkdir -p $download_dir
        git clone https://gitlab.com/jallbrit/cbonsai "$download_dir" 2>/dev/null
        make -C "$download_dir" &>/dev/null
    fi
    "$download_dir/cbonsai" -p
}; bonsai


# opencode
export PATH=/home/luis/.opencode/bin:$PATH

export NVM_DIR="$HOME/.config/nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"

# PYENV
export PYENV_ROOT="$HOME/.pyenv"
[[ -d $PYENV_ROOT/bin ]] && export PATH="$PYENV_ROOT/bin:$PATH"
eval "$(pyenv init - bash)"
