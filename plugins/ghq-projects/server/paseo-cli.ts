// Registers a directory as a Paseo project through the `paseo` CLI. The plugin SDK has no
// project-create call, and the CLI talks to the same daemon this plugin runs under.
import { errorText, findProjectForPath, type PaseoProjectEntry, type PaseoReader } from "./ghq";
import { childEnv, describeExecError, expandHome, findExecutable, pathApi, type SystemDeps } from "./system";

export const PASEO_CLI_TIMEOUT_MS = 20_000;

export interface RegisterProjectResult {
  ok: boolean;
  alreadyRegistered: boolean;
  projectId?: string;
  name?: string;
  error?: string;
}

/** Common install locations of the `paseo` CLI, checked after PATH. */
export function paseoFallbackPaths(deps: Pick<SystemDeps, "homedir" | "platform" | "env">): string[] {
  const p = pathApi(deps.platform);
  if (deps.platform === "win32") {
    return [
      deps.env.LOCALAPPDATA ? p.join(deps.env.LOCALAPPDATA, "Programs", "Paseo", "resources", "bin", "paseo.cmd") : "",
      deps.env.LOCALAPPDATA ? p.join(deps.env.LOCALAPPDATA, "Programs", "Paseo", "resources", "bin", "paseo.exe") : "",
      p.join(deps.homedir, ".local", "bin", "paseo.exe"),
    ].filter((entry) => entry.length > 0);
  }
  return [
    "/Applications/Paseo.app/Contents/Resources/bin/paseo",
    p.join(deps.homedir, "Applications", "Paseo.app", "Contents", "Resources", "bin", "paseo"),
    "/opt/homebrew/bin/paseo",
    "/usr/local/bin/paseo",
    p.join(deps.homedir, ".local", "bin", "paseo"),
  ];
}

export function resolvePaseoBinary(
  deps: Pick<SystemDeps, "env" | "platform" | "homedir" | "isExecutable">,
): string | null {
  return findExecutable("paseo", paseoFallbackPaths(deps), deps).path;
}

/**
 * Reads `projectId` and `name` from `paseo project create --json`. Accepts one object, an array, or
 * an object wrapping `project`. Missing fields come back undefined.
 */
export function parseProjectCreateOutput(stdout: string): { projectId?: string; name?: string } {
  const text = stdout.trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Some CLIs print log lines before the JSON; take the last JSON-looking block.
    const start = Math.max(text.lastIndexOf("\n{"), text.lastIndexOf("\n["));
    if (start < 0) return {};
    try {
      parsed = JSON.parse(text.slice(start + 1));
    } catch {
      return {};
    }
  }
  const pick = (value: unknown): { projectId?: string; name?: string } => {
    if (!value || typeof value !== "object") return {};
    if (Array.isArray(value)) return pick(value[0]);
    const record = value as Record<string, unknown>;
    if (record.project && typeof record.project === "object") {
      const inner = pick(record.project);
      if (inner.projectId) return inner;
    }
    const id = [record.projectId, record.id].find((candidate) => typeof candidate === "string" && candidate);
    const name = [record.name, record.projectDisplayName, record.projectName].find(
      (candidate) => typeof candidate === "string" && candidate,
    );
    return {
      ...(typeof id === "string" ? { projectId: id } : {}),
      ...(typeof name === "string" ? { name } : {}),
    };
  };
  return pick(parsed);
}

/**
 * Registers `rawPath` as a Paseo project. Returns the existing project when the path is already
 * registered. Never throws: failures come back as `{ ok: false, error }`.
 */
export async function registerProject(
  rawPath: string,
  paseo: PaseoReader,
  deps: SystemDeps,
): Promise<RegisterProjectResult> {
  const fail = (error: string): RegisterProjectResult => ({ ok: false, alreadyRegistered: false, error });
  try {
    const p = pathApi(deps.platform);
    const expanded = expandHome(rawPath, deps.homedir, deps.platform);
    if (!expanded) return fail("A project path is required.");
    if (!p.isAbsolute(expanded)) return fail(`The project path must be absolute: ${rawPath}`);
    const target = p.resolve(expanded);

    let projects: PaseoProjectEntry[] = [];
    try {
      const listed = await paseo.projects.list();
      projects = listed.projects.map((project) => ({
        projectId: project.projectId,
        name: project.projectDisplayName,
        path: project.projectRootPath,
      }));
    } catch (error) {
      // Continue: the CLI is the source of truth and reports duplicates itself.
      console.warn("[ghq-projects] Reading projects before registration failed", errorText(error));
    }
    const existing = findProjectForPath(projects, target, deps);
    if (existing) {
      return { ok: true, alreadyRegistered: true, projectId: existing.projectId, name: existing.name };
    }

    if (!deps.isDirectory(target)) return fail(`Not a directory: ${target}`);

    const binary = resolvePaseoBinary(deps);
    if (!binary) {
      return fail("The paseo CLI was not found on PATH or in the usual install locations, so the project could not be registered.");
    }

    const env = childEnv(binary, deps);
    if (deps.env.PASEO_HOME) env.PASEO_HOME = deps.env.PASEO_HOME;

    let stdout = "";
    try {
      stdout = (
        await deps.exec(binary, ["project", "create", "--json", target], {
          env,
          timeout: PASEO_CLI_TIMEOUT_MS,
        })
      ).stdout;
    } catch (error) {
      return fail(describeExecError(error, "paseo project create", PASEO_CLI_TIMEOUT_MS));
    }

    const parsed = parseProjectCreateOutput(stdout);
    if (parsed.projectId && parsed.name) {
      return { ok: true, alreadyRegistered: false, projectId: parsed.projectId, name: parsed.name };
    }

    // Fall back to the project list for whatever the CLI output did not include.
    try {
      const listed = await paseo.projects.list();
      const match = findProjectForPath(
        listed.projects.map((project) => ({
          projectId: project.projectId,
          name: project.projectDisplayName,
          path: project.projectRootPath,
        })),
        target,
        deps,
      );
      if (match) {
        return {
          ok: true,
          alreadyRegistered: false,
          projectId: parsed.projectId ?? match.projectId,
          name: parsed.name ?? match.name,
        };
      }
    } catch (error) {
      console.warn("[ghq-projects] Reading projects after registration failed", errorText(error));
    }
    return {
      ok: true,
      alreadyRegistered: false,
      ...(parsed.projectId ? { projectId: parsed.projectId } : {}),
      name: parsed.name ?? p.basename(target),
    };
  } catch (error) {
    return fail(`Registering the project failed: ${errorText(error)}`);
  }
}
