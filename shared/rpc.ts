import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const EDITABLE_FIELDS = ["provider", "model", "modeId", "thinkingOptionId", "notes"] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

const profileSchema = z.looseObject({
  name: z.string(),
  scope: z.enum(["host", "override", "project"]),
  provider: z.string(),
  model: z.string().optional(),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  notes: z.string().optional(),
  hostId: z.string().optional(),
  differs: z.array(z.object({ field: z.string(), host: z.unknown() })),
});
export type RosterProfile = z.infer<typeof profileSchema>;

/** Language-neutral warning about the merged profiles; the app words it. */
const warningSchema = z.object({
  code: z.enum(["duplicate-host", "unnamed-entry", "duplicate-entry", "provider-without-model", "orphan-entry"]),
  name: z.string().optional(),
  model: z.string().optional(),
});
export type RosterWarningData = z.infer<typeof warningSchema>;

/** Language-neutral catalog mismatch; the app words it. */
const problemSchema = z.object({
  code: z.enum(["unknown-provider", "unknown-model", "unknown-thinking", "no-thinking", "unknown-mode"]),
  value: z.string(),
  provider: z.string().optional(),
  model: z.string().optional(),
  options: z.array(z.string()).optional(),
});
export type ProblemData = z.infer<typeof problemSchema>;

export const loadRoster = defineRpc({
  name: "roster.load",
  input: z.object({ cwd: z.string().min(1) }),
  output: z.object({
    root: z.string(),
    profilesFile: z.string(),
    workflowFile: z.string(),
    profiles: z.array(profileSchema),
    warnings: z.array(warningSchema),
    workflow: z.string(),
  }),
});

export const loadCatalog = defineRpc({
  name: "roster.catalog",
  input: z.object({ cwd: z.string().min(1), provider: z.string().min(1).optional() }),
  output: z.object({
    providers: z.array(z.string()).nullable(),
    unavailable: z.array(z.string()).optional(),
    models: z
      .array(
        z.object({
          id: z.string(),
          label: z.string().optional(),
          thinkingOptions: z.array(z.object({ id: z.string(), label: z.string().optional() })).optional(),
        }),
      )
      .nullable(),
    modes: z.array(z.object({ id: z.string(), label: z.string().optional() })).nullable(),
    error: z.string().optional(),
  }),
});

const valuesSchema = z.object({
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  modeId: z.string().min(1).optional(),
  thinkingOptionId: z.string().min(1).optional(),
  notes: z.string().optional(),
});

const errorSchema = z.object({
  code: z.enum(["empty-name", "needs-provider", "not-project", "not-host", "name-taken"]),
  name: z.string(),
});

export const setRosterProfile = defineRpc({
  name: "roster.set",
  input: z.object({
    cwd: z.string().min(1),
    name: z.string().min(1),
    set: valuesSchema,
    unset: z.array(z.enum(EDITABLE_FIELDS)),
    force: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    scope: z.enum(["host", "override", "project"]).optional(),
    preserved: z.boolean().optional(),
    error: errorSchema.optional(),
    problems: z.array(problemSchema),
  }),
});

export const removeRosterProfile = defineRpc({
  name: "roster.remove",
  input: z.object({ cwd: z.string().min(1), name: z.string().min(1) }),
  output: z.object({
    removed: z.boolean(),
    kind: z.enum(["override", "project"]).nullable(),
    preserved: z.boolean(),
  }),
});

export const addWorkflowRule = defineRpc({
  name: "roster.workflow.add",
  input: z.object({ cwd: z.string().min(1), rule: z.string().min(1) }),
  output: z.object({ added: z.string() }),
});

const moveOutput = z.object({ ok: z.boolean(), error: errorSchema.optional(), preserved: z.boolean().optional() });

/** Project-only profile -> host profile, usable by every project. */
export const moveToGlobal = defineRpc({
  name: "roster.move.to-global",
  input: z.object({ cwd: z.string().min(1), name: z.string().min(1) }),
  output: moveOutput,
});

/** Host profile -> project-only profile of this project; the host profile is deleted. */
export const moveToProject = defineRpc({
  name: "roster.move.to-project",
  input: z.object({ cwd: z.string().min(1), name: z.string().min(1) }),
  output: moveOutput,
});
