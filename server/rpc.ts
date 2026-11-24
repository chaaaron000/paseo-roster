import type { RpcOutput } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  addWorkflowRule,
  loadCatalog,
  loadRoster,
  moveToGlobal,
  moveToProject,
  removeEnsemble as removeEnsembleRpc,
  removeRosterProfile,
  setEnsemble as setEnsembleRpc,
  setRosterProfile,
} from "../shared/rpc.ts";
import { ensembleViews, removeEnsemble as deleteEnsemble, setEnsemble as saveEnsemble } from "./ensemble-service.ts";
import { findProjectRoot } from "./files.ts";
import {
  addRule,
  loadCatalog as readCatalog,
  loadRoster as readRoster,
  moveToHost,
  moveToProject as moveIntoProject,
  removeProfile,
  setProfile,
} from "./service.ts";

/** JSON round trip: TOML tables come back with a null prototype. */
function plain<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function registerRpcs(server: PluginServerContext): void {
  server.handle(loadRoster, async ({ cwd }, { paseo }) => {
    const [roster, ensembles] = await Promise.all([readRoster(paseo, cwd), ensembleViews(cwd)]);
    return plain<RpcOutput<typeof loadRoster>>({
      root: roster.root,
      profilesFile: roster.profilesFile,
      workflowFile: roster.workflowFile,
      ensemblesFile: ensembles.file,
      profiles: roster.profiles,
      warnings: roster.warnings,
      workflow: roster.workflow,
      ensembles: ensembles.ensembles,
    });
  });

  server.handle(setEnsembleRpc, async ({ cwd, name, set, unset, force }, { paseo }) => {
    const outcome = await saveEnsemble(paseo, cwd, name, set, unset, force ?? false);
    return plain<RpcOutput<typeof setEnsembleRpc>>({
      ok: outcome.ok,
      error: outcome.error,
      problems: outcome.problems,
      setupProblems: outcome.setupProblems,
      created: outcome.created,
      preserved: outcome.preserved,
    });
  });

  server.handle(removeEnsembleRpc, async ({ cwd, name }) => {
    const { removed, preserved } = await deleteEnsemble(cwd, name);
    return { removed, preserved };
  });

  server.handle(loadCatalog, async ({ cwd, provider }, { paseo }) => {
    const catalog = await readCatalog(paseo, provider, findProjectRoot(cwd));
    return {
      providers: catalog.providers,
      unavailable: catalog.unavailable,
      models: catalog.models?.map((m) => ({
        id: m.id,
        label: m.label,
        thinkingOptions: m.thinkingOptions?.map((o) => ({ id: o.id, label: (o as { label?: string }).label })),
      })) ?? null,
      modes: catalog.modes?.map((m) => ({ id: m.id, label: (m as { label?: string }).label })) ?? null,
      error: catalog.error,
    };
  });

  server.handle(setRosterProfile, async ({ cwd, name, set, unset, force }, { paseo }) => {
    const outcome = await setProfile(paseo, cwd, name, set, unset, force ?? false);
    return plain<RpcOutput<typeof setRosterProfile>>({
      ok: outcome.ok,
      scope: outcome.scope,
      preserved: outcome.preserved,
      error: outcome.error,
      problems: outcome.problems,
    });
  });

  server.handle(removeRosterProfile, async ({ cwd, name }, { paseo }) => {
    const { removed, kind, preserved } = await removeProfile(paseo, cwd, name);
    return { removed, kind, preserved };
  });

  server.handle(moveToGlobal, ({ cwd, name }, { paseo }) => moveToHost(paseo, cwd, name));
  server.handle(moveToProject, ({ cwd, name }, { paseo }) => moveIntoProject(paseo, cwd, name));

  server.handle(addWorkflowRule, async ({ cwd, rule }, { paseo }) => {
    const { added } = await addRule(paseo, cwd, rule);
    return { added };
  });
}
