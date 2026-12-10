import { randomBytes, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Reuse a local key across runs. Concurrent first runs must all read the same winner. */
export function submissionKey(): string {
  if (process.env.GRAPHQL_STATS_KEY) return process.env.GRAPHQL_STATS_KEY;
  const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "graphql-query-stats");
  const path = join(dir, "key");
  try {
    return readKey(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, randomUUID());
  writeFileSync(temporary, randomBytes(64).toString("hex"), { flag: "wx", mode: 0o600 });
  try {
    linkSync(temporary, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    unlinkSync(temporary);
  }
  return readKey(path);
}

function readKey(path: string) {
  const key = readFileSync(path, "utf8").trim();
  if (!key) throw new Error(`Empty ID key at ${path}. Restore it or set GRAPHQL_STATS_KEY.`);
  return key;
}
