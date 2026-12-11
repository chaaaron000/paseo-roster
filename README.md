English | [한국어](README.ko.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md)

# Roster

Roster is a Paseo plugin that lets a project override the host's agent profiles and define project-only profiles without changing host-wide settings. It also maintains a project `WORKFLOW.md` of standing delegation rules that you state, and supports ensembles that send one request to multiple harnesses and models at once in `compare`, `harvest`, `synthesize`, or `council` mode.

## Features

- **Project-scoped agent profiles**: Override specific fields of host agent profiles (`Settings > Agents > Agent profiles`) or add project-only profiles in `.paseo/roster/profiles.toml`. Unlisted fields continue to follow the host profile. Profiles match by name, so the file can be committed and shared across machines.
- **Workflow rules**: Store standing delegation rules in `.paseo/roster/WORKFLOW.md`. Agents opened in the project receive these rules as instructions and append new rules when you state them.
- **Ensembles**: Send one request to several independent agents at once, mixing harnesses, models, permission modes, thinking levels, and per-member lenses. Runs execute in the background and notify the starting agent when done:
  - `compare`: Keep each member's draft side by side without merging.
  - `harvest`: Produce a table showing which draft handles each aspect best, without merging.
  - `synthesize` (default): Combine the strongest parts into one result with attribution.
  - `council`: Have every member review and rank all drafts anonymously before synthesizing.
- **Roster panel**: Open from the Command Center with **Open agent roster**. Manage **Global profiles**, **Project profiles**, **Workflow**, and **Ensembles**, validate choices against the host's provider catalog, reset overrides, and move profiles between global and project scope. Follows Paseo's language setting in English, Korean, Simplified Chinese, and Japanese.
- **Layout-preserving TOML edits**: Updates to `profiles.toml` and `ensembles.toml` modify only the edited entry's lines when possible, keeping comments and formatting intact.

## Project files

Roster reads host profiles and the provider catalog through the Paseo daemon, and writes only under `.paseo/roster/` in the project root:

- `.paseo/roster/profiles.toml` — Project overrides for host profiles and project-only profiles (`[[profiles]]`). Supported fields: `name`, `provider`, `model`, `modeId`, `thinkingOptionId`, `featureValues`, `options`, `notes`.
- `.paseo/roster/WORKFLOW.md` — Standing delegation rules for agents in this project.
- `.paseo/roster/ensembles.toml` — Saved ensembles (`[[ensembles]]`). Supported fields: `name`, `mode`, `members` (`provider`, `model`, `modeId`, `thinkingOptionId`, `lens`, `label`), `synthesizer`, `notes`.
- `.paseo/roster/runs/` — Output folders for ensemble runs (kept out of git), containing `prompt.md`, one folder per member with its `result.md`, `review/` (for `council`), `synthesis.md`, and `run.json`.

### Example `profiles.toml`

```toml
# Override one field of an existing host profile; other fields follow the host.
[[profiles]]
name = "Architect"
thinkingOptionId = "high"

# Define a profile that exists only in this project.
[[profiles]]
name = "Unity Builder"
provider = "codex"
model = "gpt-6.2-sol"
modeId = "auto"
notes = "Build and test C# scripts in this repository"
```

### Example `ensembles.toml`

```toml
[[ensembles]]
name = "design"
mode = "harvest"
members = [
  { provider = "claude", model = "claude-opus-5-5" },
  { provider = "codex", model = "gpt-6.2-sol", thinkingOptionId = "high" },
  { provider = "antigravity", model = "gemini-4-neon", thinkingOptionId = "high", lens = "bold and unconventional" },
]
# Omit synthesizer to have the agent that starts the run perform the synthesis.
synthesizer = { provider = "claude", model = "claude-opus-5-5" }
notes = "UI drafts"
```

## Agent tools

Roster attaches these tools to every non-background agent:

- `roster_list`: List the merged agent profiles, workflow rules, and saved ensembles for this project.
- `roster_get`: Return one resolved profile and the exact `provider` and `settings` arguments to pass to `create_agent`.
- `roster_set`: Set or unset project-scoped fields on a profile in `profiles.toml` (validated against the host's provider catalog).
- `roster_remove`: Remove a profile's entry from `profiles.toml`, resetting a host override or deleting a project-only profile.
- `roster_workflow_add`: Append a standing delegation rule to `WORKFLOW.md`.
- `roster_ensemble_run`: Start a background ensemble run from a saved ensemble or a one-off list of member setups.
- `roster_ensemble_status`: Show the status of one ensemble run or list recent runs, resuming any interrupted run.
- `roster_ensemble_set`: Create or update a saved ensemble in `ensembles.toml` (validated against the host's provider catalog).
- `roster_ensemble_remove`: Remove a saved ensemble from `ensembles.toml` (past runs remain in `runs/`).

## Requirements and installation

- **Paseo** `>= 0.17.4`, with plugins turned on for the daemon: **Settings → Plugins → Enable plugins** in the app, or `"pluginsEnabled": true` at the root of the daemon's `config.json` followed by `paseo reload`.
- **npm** on the daemon's command path. When it installs the plugin, Paseo runs the `build` step declared in `paseo-plugin.json` (`npm ci --omit=dev --ignore-scripts`) to install the plugin's only runtime dependency, `smol-toml`.

Install from GitHub:

```bash
paseo plugin install git:chaaaron000/paseo-roster
```

Add `--ref <branch, tag or commit>` to pin a version. Then check that `paseo plugin ls` shows `paseo-roster` as `running`.

Paseo plugins run as trusted, unsandboxed code on the daemon machine. Read the source before you install one.

## Development

Work on a local clone and install it by path, so Paseo runs the plugin from your folder:

```bash
git clone https://github.com/chaaaron000/paseo-roster.git
cd paseo-roster
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-roster
```

If Roster is already installed from GitHub, remove that installation first (`paseo plugin remove paseo-roster`). After each change, reload the plugin:

```bash
paseo plugin reload paseo-roster
```

## License

MIT. See [LICENSE](LICENSE).
