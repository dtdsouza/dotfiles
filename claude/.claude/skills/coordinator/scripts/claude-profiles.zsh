# Sourced by ~/.zshrc. Typing `claude` asks which account to use; `claude-twism` and `claude-personal`
# skip the question. Scripts never see this file: they find the real program on PATH.
_claude_agentctl="${${(%):-%x}:A:h}/agentctl.sh"

_claude_as() {
  local profile="$1"
  shift
  bash "$_claude_agentctl" --profile "$profile" claude "$@"
}

claude-twism() { _claude_as twism "$@" }
claude-personal() { _claude_as personal "$@" }

_claude_folder_profile() {
  case "${PWD:A}/" in
    "${HOME:A}"/workspace/github/*) print personal ;;
    *) print twism ;;
  esac
}

# `-p` (also inside a cluster such as `-cp`) and the information flags never need an account question.
_claude_runs_alone() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      --) return 1 ;;
      --print | --version | --help | -v | -h) return 0 ;;
      --*) ;;
      -*p*) return 0 ;;
    esac
  done
  return 1
}

_claude_ask() {
  local default="$1" key hint='Enter = Twism'
  [[ $default == personal ]] && hint='Enter = Personal'
  while true; do
    print -nu2 -- "Which Claude?  [t] Twism   [p] Personal   ($hint) "
    read -rk 1 key || { print -u2; return 130 }
    [[ $key == $'\n' ]] || print -u2
    case "$key" in
      $'\n' | $'\r') REPLY="$default"; return 0 ;;
      t | T | 1) REPLY=twism; return 0 ;;
      p | P | 2) REPLY=personal; return 0 ;;
      $'\e' | $'\x03' | $'\x04' | q) return 130 ;;
    esac
  done
}

claude() {
  local REPLY tab="${AGENTCTL_PROFILE:-}" person=false
  [[ -o interactive && -t 0 && -t 1 && -t 2 ]] && person=true
  if [[ $tab == personal ]]; then
    _claude_as personal "$@"
  elif ! $person || [[ -n ${CLAUDE_CONFIG_DIR:-} ]] || _claude_runs_alone "$@"; then
    command claude "$@"
  elif [[ -n $tab ]]; then
    _claude_as "$tab" "$@"
  else
    _claude_ask "$(_claude_folder_profile)" || return
    _claude_as "$REPLY" "$@"
  fi
}
