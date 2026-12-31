#!/usr/bin/env bash
# Hook for the Personal Claude: a sound, plus a bell on the tab so tmux marks it.
aplay /usr/share/sounds/sound-icons/glass-water-1.wav 2>/dev/null
tty="$(tmux display-message -p -t "${TMUX_PANE:-}" '#{pane_tty}' 2>/dev/null)"
[[ -z $tty ]] || printf '\a' >"$tty"
