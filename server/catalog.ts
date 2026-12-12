import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { workflow, workflowLibrary, type Catalog } from "../shared/builder";
import type { CatalogSnapshot } from "../shared/catalog";
import { markCustomizedDefaults, seedIntegrationAgents } from "../shared/integration-defaults";

const completeCatalog = workflowLibrary.schema.required({ workflows: true, agents: true, skills: true, hooks: true });
const snapshotSchema = z.object({ revision: z.string().min(1), values: completeCatalog });
const historyEntry = z.object({ revision: z.string(), savedAt: z.number(), workflowId: z.string(), workflow: workflow.nullable() });
const documentSchema = snapshotSchema.extend({ history: z.array(historyEntry).max(200).default([]) });

export function createCatalogStore(
  loadLegacy: () => Promise<CatalogSnapshot>,
  directory = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "paseo-workflows"),
) {
  const file = join(directory, "catalog.json");
  const listeners = new Set<(snapshot: CatalogSnapshot) => void>();
  // ponytail: one queue per plugin worker. Add a file lock if multiple aliases share the same data directory.
  let pending = Promise.resolve();
  async function readDocument(): Promise<z.output<typeof documentSchema>> {
    let contents: string;
    try {
      contents = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        const legacy = snapshotSchema.safeParse(await loadLegacy());
        if (!legacy.success) throw new Error("The previous workflow library is invalid. Restore it before editing.");
        return { ...legacy.data, values: seedIntegrationAgents(legacy.data.values), history: [] };
      }
      throw new Error("Could not read the saved workflow library.");
    }
    try {
      const document = documentSchema.parse(JSON.parse(contents));
      return { ...document, values: seedIntegrationAgents(document.values) };
    } catch {
      throw new Error("The saved workflow library is invalid. Restore catalog.json before editing.");
    }
  }

  async function persist(document: z.output<typeof documentSchema>) {
    const temporary = join(directory, `catalog-${randomUUID()}.tmp`);
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const handle = await open(temporary, "wx", 0o600);
      try {
        try {
          await handle.writeFile(JSON.stringify(document));
        } finally {
          await handle.close();
        }
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true }).catch(() => {
          console.error("Could not remove a temporary workflow library file.");
        });
      }
    } catch {
      throw new Error("Could not save the workflow library. Check the Paseo host’s data directory.");
    }
  }
  function notify(snapshot: CatalogSnapshot) {
    for (const listener of listeners) {
      try { listener(structuredClone(snapshot)); }
      catch { console.error("Could not notify a workflow library subscriber."); }
    }
  }

  const publicSnapshot = ({ revision, values }: CatalogSnapshot) => ({ revision, values });

  return {
    read() {
      return pending.then(async () => publicSnapshot(await readDocument()));
    },
    update(revision: string, edit: (catalog: Catalog) => Catalog) {
      const next = pending.then(async () => {
        const current = await readDocument();
        if (current.revision !== revision) {
          throw new Error("The workflow library changed. Reload it before saving.");
        }
        const before = structuredClone(current.values);
        const edited = completeCatalog.safeParse(edit(structuredClone(current.values)));
        if (!edited.success) {
          const { path, message } = edited.error.issues[0];
          throw new Error(path.length ? `Invalid workflow library at ${path.join(".")}. ${message}` : message);
        }
        const snapshot = { revision: randomUUID(), values: markCustomizedDefaults(before, edited.data) };
        const next = new Map(snapshot.values.workflows.map(item => [item.id, item]));
        const changes = before.workflows.filter(item => JSON.stringify(item) !== JSON.stringify(next.get(item.id)))
          .map(item => ({ revision: current.revision, savedAt: Date.now(), workflowId: item.id, workflow: item }));
        const history = [...changes, ...current.history].slice(0, 200);
        await persist({ ...snapshot, history });
        notify(snapshot);
        return structuredClone(snapshot);
      });
      pending = next.then(() => {}, () => {});
      return next;
    },
    versions(workflowId: string) {
      return pending.then(async () => {
        const { history } = await readDocument();
        return history.filter(entry => entry.workflowId === workflowId);
      });
    },
    restore(revision: string, version: string, workflowId: string) {
      const next = pending.then(async () => {
        const current = await readDocument();
        if (current.revision !== revision) throw new Error("The workflow library changed. Reload it before restoring a version.");
        const entry = current.history.find(item => item.revision === version && item.workflowId === workflowId);
        if (!entry) throw new Error("That workflow version is no longer available.");
        const historic = entry.workflow;
        if (!historic) throw new Error("That version does not contain this workflow.");
        const workflows = current.values.workflows.some(item => item.id === workflowId)
          ? current.values.workflows.map(item => item.id === workflowId ? historic : item)
          : [...current.values.workflows, historic];
        const edited = completeCatalog.safeParse({ ...current.values, workflows });
        if (!edited.success) throw new Error("That version cannot be restored because its referenced library entries changed.");
        const snapshot = { revision: randomUUID(), values: markCustomizedDefaults(current.values, edited.data) };
        const currentWorkflow = current.values.workflows.find(item => item.id === workflowId);
        const history = currentWorkflow
          ? [{ revision: current.revision, savedAt: Date.now(), workflowId, workflow: currentWorkflow }, ...current.history].slice(0, 200)
          : current.history;
        await persist({ ...snapshot, history });
        notify(snapshot);
        return structuredClone(snapshot);
      });
      pending = next.then(() => {}, () => {});
      return next;
    },
    subscribe(listener: (snapshot: CatalogSnapshot) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };

}
