# Kilo Sessions

Browse, search, preview and resume your [Kilo Code](https://kilo.ai) CLI sessions from [Orca](https://www.onorca.dev)'s sidebar.

![Kilo Sessions: a Kilo conversation open in Orca's sidebar](assets/cover.png)

## Install

```sh
orca plugin install wirexbytes/kilo-sessions
```

Orca lists the access the plugin asks for (see [Access](#access)) and installs it once you approve. Then pick the rewind icon in the right sidebar.

It needs Orca 1.4.326 or later and the `kilo` CLI. Nothing else has to be installed.

## Features

- **Where you are**: the list starts with the sessions of the focused worktree. Switch to **Repository** for every worktree of it, removed ones included, or to **All**.
- **Search**: looks through titles, messages, and the input and output of tool calls. Each result shows the matching text with your words highlighted. All words must appear; put a phrase in "quotes" to match it exactly.
- **Filters**: by agent (`code`, `plan`, `debug`, your own) and by model. **Subagents** adds the sessions agents started for their own subtasks.
- **Preview**: expand a session to read its last messages, with the tools each turn used. **Show earlier messages** goes further back.
- **Resume**: opens a terminal in the workspace that holds the session and runs `kilo --session <id>`. **Copy command** gives you the same command to run elsewhere.
- **Start new chat from this**: starts a new Kilo session in Orca's chat view that is told the last messages of the old one. You see the message before it is sent.
- **Profiles**: switch between several Kilo databases.

![The sessions of a repository, each with its agent and model](assets/screenshots/sessions.png)

![A search with highlighted matches](assets/screenshots/search.png)

![A session open at its last messages, with the buttons to resume it](assets/screenshots/preview.png)

### Where a session resumes

| The session's folder | Resume opens |
| --- | --- |
| is an Orca workspace | a terminal in that workspace |
| is inside an Orca workspace | a terminal in that workspace, with Kilo started in the folder |
| is not in any Orca workspace | a terminal in the focused workspace, with Kilo started in the folder |
| no longer exists | a terminal in the focused workspace |

The preview says which it will be before you press Resume.

If a Kilo was started for the session and still runs, or is writing an answer in it, Resume asks first: two at once can mix up the conversation. It cannot see an idle Kilo that opened the session from its own menu.

Orca does not let a terminal resume a session that one of its own chats started. For those, Resume says so and does nothing. Turn on **Resume a copy of sessions that belong to an Orca chat** in the settings to have it open a copy with the full history instead (`kilo --session <id> --fork`). The original stays as it was.

### Terminal or chat

Resume opens a terminal, because that is the only way to reopen the session itself with its full history: Orca cannot yet open an existing Kilo session as a chat. **Start new chat from this** is the next best thing. It starts a new session, sends it the last messages of the old one (up to six, the middle of very long ones left out), and tells it how to read the rest. The old session stays as it was. This first message uses your model, like any other.

## Profiles

Kilo keeps all sessions of a profile in one database. The plugin finds these by itself:

- `~/.local/share/kilo/kilo.db`, on macOS, Linux and Windows (`%USERPROFILE%\.local\share\kilo\kilo.db`)
- `$XDG_DATA_HOME/kilo/kilo.db` and the database `$KILO_DB` names, when Orca is started with those variables
- other Kilo databases in the same folder, and in folders beside it such as `kilo-work`

Add any other in the plugin's settings, under **More Kilo databases**, one per line. Give the full path of a `.db` file or of a Kilo data folder, with a name in front if you like:

```
Work = ~/work/kilo/kilo.db
/Volumes/Archive/kilo
```

With more than one database, a profile menu appears in the panel. Resuming a session of a profile that a plain `kilo` would not open sets `KILO_DB` for that one command. Kilo still uses your usual sign-in and configuration.

If no database is found, the panel explains how to set Kilo up and offers **Ask kilo where it is**, which runs `kilo db path` and adds the answer to the settings. The plugin never runs it unasked, because Kilo creates a database when it has none.

## Settings

Press the sliders icon beside the search box, or go to Settings → Plugins → Kilo Sessions in Orca.

| Setting | What it does |
| --- | --- |
| More Kilo databases | Databases to offer as profiles, one per line |
| Kilo command | What starts Kilo in your terminal; `kilo` by default |
| Resume a copy of sessions that belong to an Orca chat | Off by default. See [Where a session resumes](#where-a-session-resumes) |
| Shell of your Orca terminals (Windows only) | PowerShell, Command Prompt or Git Bash, so Resume writes a command it can read |

## Privacy

- **Read-only.** Databases are opened in SQLite's read-only mode, for one request at a time. The plugin cannot change or delete a session, and does not lock out a Kilo that is running. Kilo's databases use a write-ahead log, so SQLite itself may create its empty `-wal` and `-shm` files beside a database that nothing has open.
- **Running programs.** When you press Resume, the plugin looks through the command lines of this machine's processes for a Kilo that has the session open. It keeps none of them.
- **Local.** The plugin makes no network requests and has no telemetry. What it reads stays in its own panel, unless you press **Start new chat from this**: that sends the last messages to the model of your Kilo, as resuming the session would.
- **Little is kept.** It stores your last scope, profile and subagents choice, and its settings.

## Access

| Orca asks to | Because |
| --- | --- |
| Run its own code | Reading a SQLite database needs a worker outside the panel's sandbox |
| Read your projects and workspaces | To tell which sessions belong to the focused worktree and repository |
| Open and rename your workspaces, focus their terminals… | To show you the terminal it resumed a session in. It only focuses that terminal |
| Open terminals and run commands in them | Resume. It only runs the command shown when you point at Copy command. Start new chat from this goes through Orca's own `orca` command instead |
| Its own settings and storage | The settings above and the view you left |

## Limits

- It shows sessions of the machine Orca runs on. Workspaces on SSH hosts and paired servers have theirs elsewhere.
- Archived sessions are left out, as in Kilo.
- Searching a very large history can take a few seconds; about 2.5 for 4 GB on a laptop. After 25 seconds it shows what it has and says so.
- Windows and Linux paths and commands are covered by tests, but the plugin has so far been used on macOS only.

## Development

There is no build step. Load the folder into Orca, and it reloads as you save:

```sh
orca plugin dev load .
orca plugin test .
orca plugin validate .
```

`src/worker.ts` answers the panel, `src/worker/` holds the queries, scopes and commands, and `src/ui/` draws the panel. The tests make their own small databases.

## License

[MIT](LICENSE). Not affiliated with or endorsed by Kilo Code, Anaconda or Orca. Kilo is a name of its owner, used here to say which sessions the plugin shows.
