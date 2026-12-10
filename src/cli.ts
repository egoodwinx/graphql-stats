#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { Submission } from "./submission.ts";
import { analyzeDocument, type DocumentStats, type OperationStats } from "./analyze.ts";
import { metricVersion, summarize } from "./aggregate.ts";
import type { LexicalStats } from "./lexical.ts";
import { findNearestSchema, loadDocuments, loadSchemaSnapshot } from "./load.ts";
import { renderReport } from "./report.ts";

const HELP = `graphql-query-stats — static metrics for GraphQL documents

Usage:
  graphql-query-stats <file-or-folder>... --id-key <secret> [--schema <path>]... [--out <dir>]
  graphql-query-stats --query '<graphql string>' [--schema <path>]
  cat query.graphql | graphql-query-stats --stdin [--schema <path>]

Inputs:   *.graphql / *.gql files (one document each) and *.json persisted-query
          manifests (Apollo {operations:[{id,body}]} or a flat {hash: query} map).
Schema:   One or more *.graphqls SDL files or folders containing them.

Options:
  --schema <path>   Schema for list/self-referential depth, deprecations, validation. Repeatable.
  --nearest-schema  Give each document the nearest schema.graphqls (or lone *.graphqls) in its own
                    folder or a parent folder. For corpora where every test folder has its own schema.
                    Falls back to --schema when nothing is found.
  --out <dir>       Output folder for folder runs (default: ./query-stats-out)
  --id-key <secret>   Required for corpus runs. Reuse the same key for stable IDs.
  --omit-sensitive     Skip schema-shape metrics and literal page-size values.
  --source-kind <kind>  client, subgraph, mixed, unknown, or not-applicable.
  --sample-window <s>   Observation window for this submission.
  --selection <text>    Public description of the document selection criterion.
  --buckets <n>     Target histogram buckets per metric (default: 20)
  --query <string>  Analyze one document given inline; prints JSON
  --stdin           Analyze one document from stdin; prints JSON
  -h, --help        Show this help
`;

const sourceKinds = ["client", "subgraph", "mixed", "unknown", "not-applicable"];

async function samplingContext(values: { "source-kind"?: string; "sample-window"?: string; selection?: string }) {
  const terminal = process.stdin.isTTY && process.stderr.isTTY
    ? createInterface({ input: process.stdin, output: process.stderr }) : undefined;
  async function answer(flag: keyof typeof values, question: string, choices?: string[]) {
    let value = values[flag]?.trim();
    while (!value || (choices && !choices.includes(value))) {
      if (!terminal) throw new Error(`Supply --${flag}. ${question}`);
      value = (await terminal.question(`${question} `)).trim();
    }
    return value;
  }
  try {
    const sourceKind = await answer("source-kind", `Document origin (${sourceKinds.join("/")})?`, sourceKinds);
    const sampleWindow = await answer("sample-window", "Observation dates (or unknown/not-applicable)?");
    const selectionCriterion = await answer("selection", "How were documents selected (or unknown/not-applicable)?");
    return { sourceKind, sampleWindow, selectionCriterion };
  } finally {
    terminal?.close();
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      schema: { type: "string", multiple: true },
      out: { type: "string", default: "query-stats-out" },
      "id-key": { type: "string" },
      "omit-sensitive": { type: "boolean", default: false },
      "source-kind": { type: "string" },
      "sample-window": { type: "string" },
      selection: { type: "string" },
      buckets: { type: "string", default: "20" },
      query: { type: "string" },
      stdin: { type: "boolean", default: false },
      "nearest-schema": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help || (!positionals.length && !values.query && !values.stdin)) {
    process.stdout.write(HELP);
    return;
  }

  const schemaPaths = values.schema ?? [];
  let schema: ReturnType<typeof loadSchemaSnapshot> | undefined;
  if (schemaPaths.length) {
    try {
      schema = loadSchemaSnapshot(schemaPaths);
    } catch (e) {
      fail(`Could not load schema: ${(e as Error).message}`);
    }
  }

  // Single document → JSON on stdout
  if (values.query !== undefined || values.stdin) {
    const body = values.query ?? readFileSync(0, "utf8");
    process.stdout.write(JSON.stringify({ metricVersion, ...analyzeDocument(body, { schema: schema?.schema, omitSensitive: values["omit-sensitive"] }) }, null, 2) + "\n");
    return;
  }

  const key = values["id-key"];
  if (!key || !key.trim()) fail("Supply --id-key <secret> for a corpus run.");
  const context = await samplingContext(values);
  const { docs, warnings } = loadDocuments(positionals, schemaPaths);
  warnings.forEach((w) => console.error(`warning: ${w}`));
  if (!docs.length) fail("No .graphql, .gql or manifest .json files found.");

  // Per-document schema lookup (cached per schema file).
  const schemaCache = new Map<string, typeof schema>();
  let schemaLoadFailures = 0;
  const schemaFor = (file: string, root: string): typeof schema => {
    if (!values["nearest-schema"]) return schema;
    const path = findNearestSchema(file, root);
    if (!path) return schema;
    if (!schemaCache.has(path)) {
      try {
        schemaCache.set(path, loadSchemaSnapshot([path]));
      } catch (e) {
        schemaLoadFailures++;
        console.error(`warning: could not load ${path}: ${(e as Error).message}`);
        schemaCache.set(path, undefined);
      }
    }
    return schemaCache.get(path);
  };

  let withSchema = 0;
  const submission = new Submission(key, values["omit-sensitive"]);
  const results = docs.flatMap((d) => {
    const s = schemaFor(d.file, d.root);
    const stats = submission.add(d.body, s);
    if (!stats) return [];
    if (s) withSchema++;
    return [{ id: d.id, stats }];
  });
  if (values["nearest-schema"]) {
    console.log(`schemas: ${schemaCache.size} found, ${schemaLoadFailures} failed to load; ${withSchema}/${results.length} documents analyzed with a schema\n`);
  }
  const bucketsArg = Number(values.buckets);
  const targetBuckets = Number.isInteger(bucketsArg) && bucketsArg > 0 ? bucketsArg : 20;
  const summary = summarize(results, { schemaUsed: withSchema > 0, targetBuckets });

  const out = values.out!;
  const publicDir = join(out, "public");
  const privateDir = join(out, "private");
  mkdirSync(publicDir, { recursive: true });
  mkdirSync(privateDir, { recursive: true });
  writeFileSync(join(publicDir, "public.json"), JSON.stringify({
    metricVersion, ...context, sensitiveMetricsOmitted: values["omit-sensitive"], schemas: submission.schemas, documents: submission.documents, operations: submission.operations,
  }));
  writeFileSync(join(privateDir, "documents.csv"), documentsCsv(results));
  writeFileSync(join(privateDir, "operations.csv"), operationsCsv(results));
  writeFileSync(join(privateDir, "summary.json"), JSON.stringify(summary, null, 2));
  writeFileSync(join(privateDir, "report.html"), renderReport(summary));

  printTable(summary);
  const bad = results.filter((r) => r.stats.parseError);
  if (bad.length) {
    console.log(`\n${bad.length} document(s) failed to parse:`);
    bad.slice(0, 10).forEach((r) => console.log(`  ${r.id}: ${r.stats.parseError}`));
  }
  console.log(`\nReview ${join(publicDir, "public.json")} before sharing. Local reports: ${privateDir}`);
}

// ---------- output helpers ----------

const LEX_COLS: (keyof LexicalStats)[] = ["bytes", "lines", "tokens", "ignoredTokens", "ignoredBytes", "comments", "commentBytes", "commas"];
const OP_COLS: (keyof OperationStats)[] = [
  "rootFields", "maxFieldDepth", "maxSelectionSetDepth", "maxListFieldDepth", "maxSelfReferentialDepth",
  "maxFieldsPerSelectionSet", "maxSelectionsPerSelectionSet", "maxAliasesPerField",
  "totalFields", "totalAliases", "totalFragmentSpreads", "totalInlineFragments", "totalVariables", "totalFragments",
  "totalDirectiveUsages", "totalSkipIncludeUsages", "uniqueSkipIncludeUsages", "literalArguments",
  "typeIntrospectionFields", "schemaIntrospectionFields", "typenameFields", "deprecatedFieldUsages", "unknownFields",
  "expansionTruncated",
];

function csv(rows: unknown[][]): string {
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

function documentsCsv(results: { id: string; stats: DocumentStats }[]): string {
  const head = ["file", ...LEX_COLS, "operations", "queries", "mutations", "subscriptions", "anonymousOperations",
    "fragmentDefinitions", "unusedFragments", "directiveUsagesWritten", "validationErrors", "error"];
  return csv([
    head,
    ...results.map(({ id, stats: d }) => [
      id, ...LEX_COLS.map((k) => k === "bytes" ? d.documentByteLength : d.lexical?.[k]), d.operations, d.queries, d.mutations, d.subscriptions,
      d.anonymousOperations, d.fragmentDefinitions, d.unusedFragments, d.directiveUsagesWritten, d.validationErrors,
      d.parseError ?? d.validationMessages[0] ?? "",
    ]),
  ]);
}

function operationsCsv(results: { id: string; stats: DocumentStats }[]): string {
  const head = ["file", "operationName", "operationType", ...OP_COLS, "documentBytes", "documentTokens"];
  return csv([
    head,
    ...results.flatMap(({ id, stats: d }) =>
      d.ops.map((o) => [id, o.name, o.type, ...OP_COLS.map((k) => o[k]), d.documentByteLength, d.lexical?.tokens]),
    ),
  ]);
}

function printTable(s: ReturnType<typeof summarize>) {
  const o = s.operations;
  console.log(`${s.documents} documents, ${o.total} operations (${o.query} queries, ${o.mutation} mutations, ${o.subscription} subscriptions)`);
  console.log(`parse errors: ${s.parseErrors}` + (s.documentsWithValidationErrors !== null ? `, documents failing validation: ${s.documentsWithValidationErrors}` : ", no schema"));
  console.log(`operations using __type: ${s.operationsUsingTypeIntrospection}, __schema: ${s.operationsUsingSchemaIntrospection}`);
  if (s.operationsWithTruncatedExpansion) console.log(`operations hitting the fragment expansion limit: ${s.operationsWithTruncatedExpansion}`);
  console.log();
  const rows = [["metric", "p50", "p90", "p95", "p99", "max"], ...s.metrics.map((m) => [m.label, m.p50, m.p90, m.p95, m.p99, m.max].map(String))];
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  for (const r of rows) console.log(r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join("  "));
}

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

main().catch(error => fail(error.message));
