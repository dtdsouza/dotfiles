# Personal Claude

Daniel's instructions for personal projects. This account and these repos are personal: no company
rules, tickets or tools apply here.

## Language

English for code, comments, commits, docs and replies, unless Daniel asks for another language in the
session. Use simple English in replies.

## Code

- No emojis in code, comments or docs.
- Prefer immutability, small files (200-400 lines, 800 max) and small functions.
- Follow the conventions of the repo you are in; its own CLAUDE.md or AGENTS.md wins over this file.
  Read AGENTS.md yourself when a repo has only that one.
- Comment only what the code cannot say: a hidden constraint, a workaround, a surprising reason.
- Write tests first for features and bug fixes, and run them before saying the work is done.

## Git

- Repos live under `~/workspace/github` and are on GitHub (`gh`).
- Conventional commits (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`), small and focused.
- Start from a fresh `origin/<default branch>`. Worktrees go under `<repo>/.claude/worktrees/<name>`,
  and that folder must be gitignored.
- Pushing, merging, deploying, publishing and sending messages need Daniel's OK first.
- Never commit secrets, and never print them.

## Files for Daniel to read

- Every plan or spec `.md` gets a self-contained `.html` copy next to it.
- Put reports, demos and videos in `<workdir>/.claude/tmp/<task-id>/`; the phone dashboard shows them.
- End the message with the full `file://` path of any HTML file made for Daniel.

## Work projects

`~/workspace/twism` belongs to the Twism Claude. If a request is about Twism work, say so and let
Daniel, or the coordinators between them, move it there.
