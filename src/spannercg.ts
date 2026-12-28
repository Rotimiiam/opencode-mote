import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface SpannerCGStatus {
  configured: boolean;
  configPath: string | null;
  repoId: string | null;
  repoConfigPath: string | null;
}

/**
 * Lightweight, side-effect-free detection of SpannerCG (cloudspannerecosystem/spannercg)
 * configuration for the current machine and repository.
 * Never reads or returns cloud credentials, tokens, or connection secrets.
 */
export function detectSpannerCG(worktree: string): SpannerCGStatus {
  const globalConfigPath = path.join(os.homedir(), ".config", "spannercg", "config.json");
  let configured = false;
  let configPath: string | null = null;
  try {
    if (fs.existsSync(globalConfigPath)) {
      configured = true;
      configPath = globalConfigPath;
    }
  } catch {
    // ignore fs errors
  }

  let repoId: string | null = null;
  let repoConfigPath: string | null = null;
  try {
    let dir = path.resolve(worktree || process.cwd());
    for (let depth = 0; depth < 6; depth++) {
      const candidate = path.join(dir, "spannercg.json");
      if (fs.existsSync(candidate)) {
        repoConfigPath = candidate;
        try {
          const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as Record<string, unknown>;
          if (typeof parsed?.repoId === "string" && parsed.repoId.trim()) {
            repoId = parsed.repoId.trim();
          }
        } catch {
          // leave repoId null if malformed
        }
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // ignore fs errors
  }

  return { configured, configPath, repoId, repoConfigPath };
}

export function spannerCGBriefHint(status: SpannerCGStatus): string | null {
  if (!status.configured) return null;
  if (status.repoId) {
    return `Code graph (SpannerCG repoId="${status.repoId}") is configured: prefer spannercg_* queries for navigation/call-paths/blast-radius before broad grep.`;
  }
  return `SpannerCG is configured on this machine: use spannercg_* tools if the target repo is indexed before broad grep.`;
}
