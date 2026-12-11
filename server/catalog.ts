import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { workflowLibrary, type Catalog } from "../shared/builder";
import type { CatalogSnapshot } from "../shared/catalog";

const completeCatalog = workflowLibrary.schema.required();
const snapshotSchema = z.object({ revision: z.string().min(1), values: completeCatalog });

export function createCatalogStore(
  loadLegacy: () => Promise<CatalogSnapshot>,
  directory = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "paseo-workflows"),
) {
  const file = join(directory, "catalog.json");
  const listeners = new Set<(snapshot: CatalogSnapshot) => void>();
  // ponytail: one queue per plugin worker. Add a file lock if multiple aliases share the same data directory.
  let pending = Promise.resolve();

  async function readCurrent(): Promise<CatalogSnapshot> {
    let contents: string;
    try {
      contents = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        const legacy = snapshotSchema.safeParse(await loadLegacy());
        if (!legacy.success) throw new Error("The previous workflow library is invalid. Restore it before editing.");
        return legacy.data;
      }
      throw new Error("Could not read the saved workflow library.");
    }
    try {
      return snapshotSchema.parse(JSON.parse(contents));
    } catch {
      throw new Error("The saved workflow library is invalid. Restore catalog.json before editing.");
    }
  }

  async function persist(snapshot: CatalogSnapshot) {
    const temporary = join(directory, `catalog-${randomUUID()}.tmp`);
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const handle = await open(temporary, "wx", 0o600);
      try {
        try {
          await handle.writeFile(JSON.stringify(snapshot));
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

  return {
    read() {
      return pending.then(readCurrent);
    },
    update(revision: string, edit: (catalog: Catalog) => Catalog) {
      const next = pending.then(async () => {
        const current = await readCurrent();
        if (current.revision !== revision) {
          throw new Error("The workflow library changed. Reload it before saving.");
        }
        const edited = completeCatalog.safeParse(edit(current.values));
        if (!edited.success) {
          const { path, message } = edited.error.issues[0];
          throw new Error(path.length ? `Invalid workflow library at ${path.join(".")}. ${message}` : message);
        }
        const snapshot = { revision: randomUUID(), values: edited.data };
        await persist(snapshot);
        for (const listener of listeners) {
          try {
            listener(structuredClone(snapshot));
          } catch {
            console.error("Could not notify a workflow library subscriber.");
          }
        }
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
