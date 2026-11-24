Roster lets a project change Paseo's agent profiles for itself, and keeps the rules you set for how work is delegated in that project.

Your host's agent profiles (Settings > Agents > Agent profiles) stay the global source. A project file, `.paseo/roster/profiles.toml`, names a host profile and stores only the fields that differ, such as a stronger thinking level for one repository. Fields it does not list keep following the host profile. A name that no host profile has defines a profile that exists only in that project. Profiles are matched by name, so the file can be committed and shared between machines.

`.paseo/roster/WORKFLOW.md` starts empty. When you tell an agent a standing rule, such as "from now on, have Scout do research and report sources", the agent appends it. Agents opened in that project receive the rules as instructions.

## In the app

Open the Roster panel from the Command Center with "Open agent roster". It shows global profiles (the host's, with what this project changed) and project profiles in separate sections, and edits a profile with provider, model, mode and thinking choices taken from the host's provider catalog, plus free-form notes. A field set to "Follow host" keeps following the host profile, and Reset drops the project's change. The panel also shows the workflow rules and can append one.

A profile can move between the two sections. Moving a project profile to the global profiles adds it to the host's agent profiles and removes it from the project file. Moving a global profile into the project keeps the values this project used as a project profile and deletes the host profile, so other projects can no longer use it; the panel asks for confirmation first.

The panel follows the app language (Settings > General > Language) in English, Korean, Japanese and Simplified Chinese; other languages show English.

## For agents

Agents get these tools:

- `roster_list`: the merged profiles and the workflow rules.
- `roster_get`: one profile and the exact provider and settings to pass to `create_agent`.
- `roster_set` and `roster_remove`: change or drop this project's entry for a profile. Provider, model, mode and thinking ids are checked against the host's catalog, and a mismatch is not saved.
- `roster_workflow_add`: append a rule to the workflow.

The tools are attached to every agent that is not a background helper.

## What it reads and writes

Roster reads the host's agent profiles and provider catalog through the daemon, and writes only inside `.paseo/roster/` of the project. Edits to `profiles.toml` change only the lines of the profile being edited, so your comments and layout stay. A file laid out in a way Roster cannot edit line by line, such as profiles written as an inline array, is rewritten in full, and the tool or panel says so.
