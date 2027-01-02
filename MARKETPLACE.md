# Marketplace listing

Copy for the Orca Plugins Directory. The images it names are listed in `orca-plugin.json`, where Orca reads them.

## Title

Kilo Sessions

## Tagline

Find any Kilo Code conversation and pick it up where you left off, right in Orca.

## Summary

Kilo Sessions puts your Kilo Code CLI history in Orca's sidebar. See the sessions of the worktree you are in, search everything you and Kilo ever said, read the last messages, and resume in the right worktree with one click. It reads Kilo's database read-only.

## Keywords

kilo, kilo-code, sessions, history, search, resume, ai-agents, worktrees, sqlite

Orca's manifest has no keywords field. Add these as GitHub topics, with `orca-plugin`, which is how the directory finds the repository.

## Description

You solved this last month, in some worktree, with some agent. Kilo still has the conversation. Kilo Sessions helps you find it.

### Sessions where you work

The list follows the workspace you have open. Widen it to every worktree of the project, including ones you have since removed, or to your whole history. Narrow it by agent and model.

### Search the whole conversation

Search looks through your messages, Kilo's answers, and the commands and output of its tools, as well as titles. Each result shows the text that matched, highlighted.

### Read before you resume

Expand a session to read its last messages and see which tools each turn used. Go back as far as you like.

### Resume in the right place

Resume opens a terminal in the worktree the session belongs to and starts Kilo with its full history. If that folder is gone, the panel tells you where it will open instead. Prefer your own terminal? Copy the command.

Would you rather chat? Start new chat from this opens a new Kilo session in Orca's chat view and tells it the last messages of the old one. Or hand the session to another agent, such as Claude or Codex.

### Tidy up

Delete sessions you no longer need. The panel asks first, and Kilo does the deleting.

### More than one Kilo

Keep work and personal sessions in separate databases? Switch between them from the panel. Kilo's usual locations are found on macOS, Linux and Windows.

## Profiles and settings

- **More Kilo databases**: one per line, as a path or `Name = path`. Each becomes a profile in the panel. Databases in Kilo's usual folders need no setting.
- **Kilo command**: change it if `kilo` is not on your PATH, or to start it with options.
- **Resume a copy of sessions that belong to an Orca chat**: off by default. Orca lets a terminal open only a copy of those.
- **Shell of your Orca terminals**: on Windows, choose PowerShell, Command Prompt or Git Bash.

Resuming from another profile sets `KILO_DB` for that command; in PowerShell and Command Prompt, for that terminal.

## Privacy

- Databases are opened read-only. The plugin never writes to them, and a running Kilo is not locked out.
- The plugin itself makes no network requests and has no telemetry or account.
- Before it resumes or deletes a session, the plugin looks through this machine's running programs for a Kilo that has the session open, and asks you first if there is one.
- Delete asks first, then runs Kilo's own `kilo session delete`.
- Resume runs one command, `kilo --session <id>`, and only when you press it. It adds `--fork`, to open a copy, only for a session that an Orca chat holds and only if you turned that on.
- Start new chat from this sends the last messages of that session to the model your Kilo uses, and Hand off to another agent to the agent you pick. It shows you the message first.

## Installation

```sh
orca plugin install wirexbytes/kilo-sessions
```

Approve the access Orca lists, then open the rewind icon in the right sidebar. Needs Orca 1.4.326 or later and the Kilo Code CLI (`npm install -g @kilocode/cli`).

Not affiliated with or endorsed by Kilo Code, Anaconda or Orca.

## Images

| File | Size | Caption |
| --- | --- | --- |
| `assets/cover.png` | 1280x800 | Cover |
| `assets/screenshots/sessions.png` | 1280x800 | Every session of the project, whichever worktree it ran in |
| `assets/screenshots/search.png` | 1280x800 | Search what was said, not just the titles |
| `assets/screenshots/preview.png` | 1280x800 | Read the last messages, then resume in the right worktree |
| `assets/screenshots/menu.png` | 1280x800 | Hand a session to another agent, copy its command or delete it |

The screenshots show the plugin's own panel with invented sessions, in a drawn Orca window.
