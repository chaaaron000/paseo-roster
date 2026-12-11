Roster lets a project change Paseo's agent profiles for itself, and keeps the rules you set for how work is delegated in that project.

Your host's agent profiles (Settings > Agents > Agent profiles) stay the global source. A project file, `.paseo/roster/profiles.toml`, names a host profile and stores only the fields that differ, such as a stronger thinking level for one repository. Fields it does not list keep following the host profile. A name that no host profile has defines a profile that exists only in that project. Profiles are matched by name, so the file can be committed and shared between machines.

`.paseo/roster/WORKFLOW.md` starts empty. When you tell an agent a standing rule, such as "from now on, have Scout do research and report sources", the agent appends it. Agents opened in that project receive the rules as instructions.

## Ensembles

An ensemble sends one request to several agents at once, for work where different models' takes are worth comparing, such as UI designs or story drafts. Each member is its own setup, separate from the agent profiles: a harness (provider), a model, and optionally a permission mode and a thinking level, so one ensemble can mix Claude, Codex, Oh My Pi and any other harness the host has. Ask an agent for a run ("get drafts of this from Opus, GPT and Gemini"), or save a named ensemble in the Roster panel or in `.paseo/roster/ensembles.toml`:

```toml
[[ensembles]]
name = "design"
mode = "harvest"
members = [
  { provider = "claude", model = "claude-opus-5-5" },
  { provider = "codex", model = "gpt-6.2-sol", thinkingOptionId = "high" },
  { provider = "omp", model = "google/gemini4neon", thinkingOptionId = "high", lens = "bold and unconventional" },
]
synthesizer = { provider = "claude", model = "claude-opus-5-5" }   # left out, the agent that starts the run synthesizes
notes = "UI drafts"
```

Each member runs as its own agent with the same request and writes to its own folder; a lens adds an angle for one member only, and a label names the member's agent and folder (the model by default). Members write a result file, so give each one a permission mode that lets it write without asking, or approve its requests while the run goes on. The mode decides what happens after the drafts:

- `compare`: nothing. The drafts sit side by side for you to read.
- `harvest`: a table of which draft handles each aspect best, without merging them.
- `synthesize` (the default): one result that combines the strongest parts, with where each idea came from.
- `council`: every member reviews and ranks all drafts with the names hidden, then the synthesis weighs those reviews.

The run goes on in the background, and the agent that started it gets a message when it finishes. Each run is a folder under `.paseo/roster/runs/` (kept out of git): `prompt.md`, one folder per member with its `result.md`, `review/` for a council, `synthesis.md`, and `run.json` with each step's state.

## In the app

Open the Roster panel from the Command Center with "Open agent roster". It shows global profiles (the host's, with what this project changed) and project profiles in separate sections, and edits a profile with provider, model, mode and thinking choices taken from the host's provider catalog, plus free-form notes. A field set to "Follow host" keeps following the host profile, and Reset drops the project's change. The panel also shows the workflow rules and can append one.

The Ensembles section lists this project's ensembles with their mode, members and synthesizer, and says why one cannot run, for example a member without a harness. Its editor sets the name, mode, notes, and for each member and the synthesizer a harness, model, permission mode and thinking level taken from the host's provider catalog, plus each member's lens and display name; a setup the catalog does not offer is not saved unless you choose to save it anyway. Saved members open folded to a one-line summary and unfold one at a time or all at once. The mode menu explains, step by step, how each mode runs while you point at it. Runs are started by asking an agent.

A profile can move between the two sections. Moving a project profile to the global profiles adds it to the host's agent profiles and removes it from the project file. Moving a global profile into the project keeps the values this project used as a project profile and deletes the host profile, so other projects can no longer use it; the panel asks for confirmation first.

The panel follows the app language (Settings > General > Language) in English, Korean, Japanese and Simplified Chinese; other languages show English.

## For agents

Agents get these tools:

- `roster_list`: the merged profiles and the workflow rules.
- `roster_get`: one profile and the exact provider and settings to pass to `create_agent`.
- `roster_set` and `roster_remove`: change or drop this project's entry for a profile. Provider, model, mode and thinking ids are checked against the host's catalog, and a mismatch is not saved.
- `roster_workflow_add`: append a rule to the workflow.
- `roster_ensemble_run`: start an ensemble run, from a saved ensemble or a one-off list of member setups.
- `roster_ensemble_status`: show a run or the latest runs. A run that stopped, for example after a daemon restart, carries on when it is looked at.
- `roster_ensemble_set` and `roster_ensemble_remove`: change or drop a saved ensemble. Harness, model, mode and thinking ids are checked against the host's catalog, and a mismatch is not saved.

The tools are attached to every agent that is not a background helper.

## What it reads and writes

Roster reads the host's agent profiles and provider catalog through the daemon, and writes only inside `.paseo/roster/` of the project. Ensemble members are told to write only in their own run folder. Edits to `profiles.toml` and `ensembles.toml` change only the lines of the entry being edited, so your comments and layout stay. A file laid out in a way Roster cannot edit line by line, such as profiles written as an inline array, is rewritten in full, and the tool or panel says so.

## Setup

The daemon needs npm on its command path. When Roster is installed from Git or the registry, Paseo runs the build step in `paseo-plugin.json`, `npm ci --omit=dev --ignore-scripts`, to fetch its one runtime dependency, `smol-toml`, at the version pinned in the committed lockfile.
