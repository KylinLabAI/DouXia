# CLAUDE.md

Instructions for Claude Code when working in this repository.

**BLOCKING REQUIREMENT — READ THIS FIRST:**
Before doing any work in any session, your FIRST action MUST be to use the
Read tool to read [AGENTS.md](AGENTS.md). AGENTS.md contains behavioral
guidelines (Document First Then Implement, Surgical Changes, Simplicity
First, etc.) and editing rules that OVERRIDE your default behavior. All
content in AGENTS.md applies to Claude Code as well. Do not skip this step.

## Claude Code Notes

- Use plan mode for IPC contract changes or database schema changes.
- Extended thinking is recommended for Electron main ↔ renderer architecture decisions.
- All source is under `douxia-app/` — run commands from that directory.
- **Do NOT add `Co-Authored-By: Claude ...` to commit messages.** Commits are authored by the human committer only.
