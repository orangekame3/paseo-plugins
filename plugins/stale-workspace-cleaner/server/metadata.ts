/// <reference types="node" />
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { describeError, logError } from "./log";

// Fields the daemon persists in <home>/projects/workspaces.json that the SDK
// workspace descriptor does not always expose (notably `updatedAt`).
const workspaceRecordSchema = z.object({
  workspaceId: z.string(),
  cwd: z.string().nullish(),
  kind: z.string().nullish(),
  pinnedAt: z.string().nullish(),
  createdAt: z.string().nullish(),
  updatedAt: z.string().nullish(),
  archivedAt: z.string().nullish(),
});

export type WorkspaceRecord = z.output<typeof workspaceRecordSchema>;

export function resolveDaemonHome(): string {
  const fromEnv = process.env.PASEO_HOME?.trim();
  return fromEnv ? fromEnv : join(homedir(), ".paseo");
}

/**
 * Best-effort supplemental lookup keyed by workspace ID. Any failure yields an
 * empty map so the cleaner falls back to SDK data only.
 */
export async function readWorkspaceRecords(): Promise<Map<string, WorkspaceRecord>> {
  const records = new Map<string, WorkspaceRecord>();
  const path = join(resolveDaemonHome(), "projects", "workspaces.json");
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      logError("metadata.read_failed", { path, message: describeError(error) });
    }
    return records;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    logError("metadata.parse_failed", { path, message: describeError(error) });
    return records;
  }
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === "object"
      ? Object.values(parsed)
      : [];
  for (const entry of entries) {
    const result = workspaceRecordSchema.safeParse(entry);
    if (result.success) records.set(result.data.workspaceId, result.data);
  }
  return records;
}
