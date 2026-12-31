#!/usr/bin/env bash
# Sets up and switches the Personal profile. It never logs in, starts, stops or restarts anything.
#   personal-setup.sh install      create ~/.claude-personal (keeps files that already exist)
#   personal-setup.sh use claude   point the personal profile at Claude, keeping a backup
#   personal-setup.sh use codex    put that backup back
#   personal-setup.sh status       what is installed and which program the profile uses
set -euo pipefail

SCRIPTS_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
SKILL_DIR="$(dirname "$SCRIPTS_DIR")"
CLAUDE_HOME="$HOME/.claude-personal"
PROFILES_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/agentctl/profiles"
PROFILE_FILE="$PROFILES_DIR/personal.env"
# Not *.env: agentctl and the dashboard would load it as one more profile.
CODEX_BACKUP="$PROFILES_DIR/personal.codex-backup"
SWITCHED_KEYS='AGENTCTL_(HARNESS|ALLOWED_HARNESSES|MODEL|COORDINATOR_MODEL|KEEP_ENV|CLAUDE_CONFIG_DIR)'

die() { echo "personal-setup: $*" >&2; exit 1; }

harness() { sed -n 's/^AGENTCTL_HARNESS=//p' "$PROFILE_FILE" 2>/dev/null | tail -n 1; }

link() {
  local target="$1" path="$2"
  if [[ -e $path || -L $path ]]; then
    echo "kept $path"
    return
  fi
  ln -s "$target" "$path"
  echo "linked $path"
}

install_home() {
  mkdir -p "$CLAUDE_HOME/skills/coordinator"
  chmod 700 "$CLAUDE_HOME"
  link "$SKILL_DIR/personal-config/CLAUDE.md" "$CLAUDE_HOME/CLAUDE.md"
  link "$SKILL_DIR/PERSONAL.md" "$CLAUDE_HOME/skills/coordinator/SKILL.md"
  # A copy, not a link: Claude rewrites this file itself.
  if [[ -e $CLAUDE_HOME/settings.json ]]; then
    echo "kept $CLAUDE_HOME/settings.json"
  else
    sed -e "s|__HOME__|$HOME|g" -e "s|__AGENTCTL__|$SCRIPTS_DIR/agentctl.sh|g" -e "s|__BELL__|$SCRIPTS_DIR/bell.sh|g" \
      "$SKILL_DIR/personal-config/settings.json" >"$CLAUDE_HOME/settings.json"
    echo "wrote $CLAUDE_HOME/settings.json"
  fi
}

use_claude() {
  [[ -f $PROFILE_FILE ]] || die "$PROFILE_FILE does not exist"
  [[ -f $CLAUDE_HOME/settings.json ]] || die "run 'personal-setup.sh install' first"
  [[ $(harness) != claude ]] || { echo "the personal profile already uses Claude"; return; }
  cp -p "$PROFILE_FILE" "$CODEX_BACKUP"
  local next
  next="$(mktemp "$PROFILES_DIR/.personal.XXXXXX")"
  {
    grep -vE "^$SWITCHED_KEYS=" "$CODEX_BACKUP" || true
    printf '%s\n' '# Written by personal-setup.sh; the Codex version is in personal.codex-backup.' \
      'AGENTCTL_HARNESS=claude' 'AGENTCTL_ALLOWED_HARNESSES=claude' 'AGENTCTL_MODEL=sonnet' \
      'AGENTCTL_COORDINATOR_MODEL=opus' 'AGENTCTL_CLAUDE_CONFIG_DIR=$HOME/.claude-personal'
  } >"$next"
  chmod --reference="$CODEX_BACKUP" "$next"
  mv "$next" "$PROFILE_FILE"
  echo "the personal profile now uses Claude; backup: $CODEX_BACKUP"
}

use_codex() {
  [[ -f $CODEX_BACKUP ]] || die "no backup at $CODEX_BACKUP; nothing changed"
  cp -p "$CODEX_BACKUP" "$PROFILE_FILE"
  echo "the personal profile uses Codex again"
}

show_status() {
  local name
  echo "profile uses: $(harness)"
  for name in CLAUDE.md settings.json skills/coordinator/SKILL.md; do
    if [[ -e $CLAUDE_HOME/$name ]]; then echo "ok       $CLAUDE_HOME/$name"; else echo "missing  $CLAUDE_HOME/$name"; fi
  done
}

case "${1:-} ${2:-}" in
  "install ") install_home ;;
  "use claude") use_claude ;;
  "use codex") use_codex ;;
  "status ") show_status ;;
  *) sed -n '3,6s/^# *//p' "$0"; exit 1 ;;
esac
