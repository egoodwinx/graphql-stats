import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { buildASTSchema, buildClientSchema, printSchema, parse, visit, Kind, type GraphQLSchema } from "graphql";

const DOC_EXT = new Set([".graphql", ".gql"]);

/** Load a schema from SDL file(s), a directory of SDL files, or an introspection JSON result. */
export function loadSchema(paths: string[]): GraphQLSchema {
  return loadSchemaSnapshot(paths).schema;
}

export function loadSchemaSnapshot(paths: string[]) {
  const files = paths.flatMap((p) =>
    statSync(p).isDirectory() ? walk(p).filter((f) => extname(f) === ".graphqls") : [p],
  );
  if (files.length === 1 && extname(files[0]) === ".json") {
    const json = JSON.parse(readFileSync(files[0], "utf8"));
    const schema = buildClientSchema(json.data ?? json);
    return { schema, source: printSchema(schema) };
  }
  if (!files.length || files.some(file => extname(file) !== ".graphqls")) {
    throw new Error("Schema SDL must use .graphqls files (or supply a single introspection .json file).");
  }
  const source = files.map((f) => readFileSync(f, "utf8")).join("\n");
  const sdl = parse(source);
  // assumeValidSDL tolerates unknown directives (e.g. federation's @key) in vendor schemas.
  try {
    return { schema: buildASTSchema(sdl, { assumeValidSDL: true }), source };
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    // graphql-js 16 builds default values eagerly, so an input type whose field default refers to
    // the type itself (input X { x: X = { x: … } }) recurses forever. Field defaults on input types
    // don't affect any metric or query validation here, so retry without them. Argument and
    // directive-argument defaults are kept because validation uses them.
    const dropFieldDefaults = (node: any) => ({
      ...node,
      fields: node.fields?.map((f: any) => ({ ...f, defaultValue: undefined })),
    });
    const stripped = visit(sdl, {
      [Kind.INPUT_OBJECT_TYPE_DEFINITION]: dropFieldDefaults,
      [Kind.INPUT_OBJECT_TYPE_EXTENSION]: dropFieldDefaults,
    });
    return { schema: buildASTSchema(stripped, { assumeValidSDL: true }), source };
  }
}

export interface InputDocument {
  /** File path relative to the input root, plus "#id" for manifest entries. */
  id: string;
  body: string;
  /** Absolute path of the source file. */
  file: string;
  /** The input folder this document was found under (used to bound schema lookup). */
  root: string;
}

/**
 * Collect documents from files and folders:
 *  - *.graphql / *.gql  → one document per file
 *  - *.json             → persisted-query manifests: Apollo format ({operations:[{id,body}]})
 *                          or a flat {hash: "query text"} map (Relay, most APQ dumps).
 *                          Other JSON (variables, expected results…) is skipped quietly.
 * Paths in `exclude` (e.g. the schema) are skipped.
 */
export function loadDocuments(paths: string[], exclude: string[] = []): { docs: InputDocument[]; warnings: string[] } {
  const skip = new Set(exclude.map((p) => resolve(p)));
  const docs: InputDocument[] = [];
  const warnings: string[] = [];
  let skippedJson = 0;

  for (const root of paths) {
    if (exclude.some(p => {
      const rel = relative(resolve(p), resolve(root));
      return rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel));
    })) continue;
    const isDir = statSync(root).isDirectory();
    const files = isDir ? walk(root, skip) : [root];
    for (const file of files) {
      if (skip.has(resolve(file))) continue;
      const id = isDir ? relative(root, file) : file;
      const ext = extname(file);
      const abs = resolve(file);
      const base = { file: abs, root: resolve(isDir ? root : dirname(root)) };
      if (DOC_EXT.has(ext)) {
        docs.push({ id, body: readFileSync(file, "utf8"), ...base });
      } else if (ext === ".json") {
        const entries = readManifest(readFileSync(file, "utf8"));
        if (!entries) skippedJson++;
        else for (const [key, body] of entries) docs.push({ id: `${id}#${key}`, body, ...base });
      }
    }
  }
  if (skippedJson) warnings.push(`skipped ${skippedJson} JSON file(s) that aren't persisted-query manifests`);
  return { docs, warnings };
}

function readManifest(text: string): [string, string][] | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (json && typeof json === "object" && Array.isArray((json as any).operations)) {
    const ops = (json as any).operations as any[];
    // At least one op needs a body string for this to count as the Apollo format; ops without
    // one (vs. ops with a body graphql-js just fails to parse) have nothing to analyze, so they're dropped.
    if (ops.some((o) => typeof o?.body === "string")) {
      return ops
        .map((o, i): [string, unknown] => [String(o?.id ?? o?.name ?? i), o?.body])
        .filter((e): e is [string, string] => typeof e[1] === "string");
    }
  }
  if (json && typeof json === "object" && !Array.isArray(json)) {
    const entries = Object.entries(json as Record<string, unknown>);
    // Every value must be a string, and at least one must parse as GraphQL, so variables files
    // ({"id": "123"}) aren't mistaken for manifests. A single malformed query doesn't disqualify
    // an otherwise valid manifest — it flows through and surfaces as a normal per-document parse error.
    if (entries.length && entries.every(([, v]) => typeof v === "string") && entries.some(([, v]) => parsesAsGraphQL(v as string))) {
      return entries as [string, string][];
    }
  }
  return null;
}

function parsesAsGraphQL(text: string): boolean {
  try {
    parse(text, { noLocation: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Nearest schema for a document: walk up from its folder to the input root and return the first
 * `schema.graphqls`, or the only `*.graphqls` file in a folder. Used for corpora where each test
 * folder carries its own schema.
 */
export function findNearestSchema(file: string, root: string): string | undefined {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const names = readdirSync(dir);
    if (names.includes("schema.graphqls")) return join(dir, "schema.graphqls");
    const sdl = names.filter((n) => n.endsWith(".graphqls"));
    if (sdl.length === 1) return join(dir, sdl[0]);
    if (dir === root || dirname(dir) === dir || !dir.startsWith(root)) return undefined;
  }
}

function walk(dir: string, skip?: Set<string>): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (skip?.has(resolve(p))) continue;
    if (statSync(p).isDirectory()) out.push(...walk(p, skip));
    else out.push(p);
  }
  return out;
}
