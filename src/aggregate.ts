import type { DocumentStats, OperationStats } from "./analyze.ts";
import type { LexicalStats } from "./lexical.ts";

export const metricVersion = 3;

export interface MetricDef {
  key: string;
  label: string;
  level: "document" | "operation";
  /** Only meaningful when a schema was supplied. */
  needsSchema?: boolean;
  /** Only operations of this type are counted (e.g. root fields of mutations). */
  opType?: OperationStats["type"];
  description: string;
  get: (doc: DocumentStats, op?: OperationStats) => number | null;
}

const lex = (k: keyof LexicalStats, label: string, description: string): MetricDef => ({
  key: k,
  label,
  level: "document",
  description,
  get: (d) => (d.lexical ? d.lexical[k] : null),
});
const op = (k: keyof OperationStats, label: string, description: string, extra: Partial<MetricDef> = {}): MetricDef => ({
  key: k,
  label,
  level: "operation",
  description,
  get: (_d, o) => (o ? (o[k] as number | null) : null),
  ...extra,
});

export const METRICS: MetricDef[] = [
  // parse cost
  lex("bytes", "Bytes", "UTF-8 size of the document."),
  lex("tokens", "Tokens", "Lexical tokens, excluding comments — what graphql-js maxTokens limits."),
  lex("ignoredTokens", "Ignored tokens", "Whitespace, line terminators, commas and comments."),
  lex("ignoredBytes", "Ignored bytes", "Bytes spent on ignored tokens; high values mean the document isn't minified."),
  lex("lines", "Lines", "Line count."),
  lex("comments", "Comments", "# comments in the document."),
  { key: "operations", label: "Operations per document", level: "document", description: "Operation definitions in one document.", get: (d) => (d.parseError ? null : d.operations) },
  { key: "fragmentDefinitions", label: "Fragment definitions per document", level: "document", description: "Fragment definitions in one document.", get: (d) => (d.parseError ? null : d.fragmentDefinitions) },
  { key: "unusedFragments", label: "Unused fragments per document", level: "document", description: "Fragments no operation uses (invalid per spec).", get: (d) => (d.parseError ? null : d.unusedFragments) },

  // depth
  op("maxFieldDepth", "Max field depth", "Non-leaf fields on the deepest path; leaf-only operations have depth zero."),
  op("maxSelectionSetDepth", "Max selection set depth", "Selection set nesting, where inline fragments and fragment spreads also add a level."),
  op("maxListFieldDepth", "Max list field depth", "Most list-returning fields on one path — the multiplier chain behind response size.", { needsSchema: true }),
  op("maxAbstractSelectionDepth", "Max abstract selection depth", "Most interface- or union-returning fields on one expanded path.", { needsSchema: true }),
  op("maxSelfReferentialDepth", "Max self-referential depth", "Most times a type recurs on one path (user→friends→friends = 2).", { needsSchema: true }),

  // breadth
  op("maxFieldsPerSelectionSet", "Max fields per selection set", "Distinct response keys in one selection set after merging fragments."),
  op("maxSelectionsPerSelectionSet", "Max selections per selection set (as written)", "Fields + spreads + inline fragments written directly in one selection set."),
  op("maxAliasesPerField", "Max aliases per field", "Distinct aliases the same field is requested under in one selection set."),
  op("rootFields", "Root fields (all operations)", "Distinct root response keys."),
  op("rootFields", "Root fields (mutations)", "Distinct root mutation fields — each one runs serially.", { opType: "mutation", key: "mutationRootFields" }),

  // totals
  op("totalFields", "Total fields", "Field selections with fragments expanded."),
  op("totalAliases", "Total aliases", "Aliased field selections, expanded."),
  op("totalFragmentSpreads", "Total fragment spreads", "Fragment spreads, expanded."),
  op("totalInlineFragments", "Total inline fragments", "Inline fragments, expanded."),
  op("totalFragments", "Fragments used", "Distinct fragment definitions an operation uses."),
  op("totalVariables", "Variables", "Variable definitions on an operation."),
  op("totalDirectiveUsages", "Directive usages", "All directive usages, expanded."),
  op("totalSkipIncludeUsages", "@skip/@include usages", "@skip and @include usages, expanded."),
  op("uniqueSkipIncludeUsages", "Unique @skip/@include signatures", "Distinct (directive, if-value) pairs, e.g. @skip(if: $a)."),
  op("literalArguments", "Literal arguments", "Arguments with hard-coded values instead of variables."),

  // introspection & schema
  op("typeIntrospectionFields", "__type usages", "__type introspection fields."),
  op("schemaIntrospectionFields", "__schema usages", "__schema introspection fields."),
  op("typenameFields", "__typename usages", "__typename fields, expanded."),
  op("deprecatedFieldUsages", "Deprecated field usages", "Selections of deprecated fields.", { needsSchema: true }),
];

export interface Bucket {
  from: number;
  to: number; // inclusive
  count: number;
  cumulativePct: number;
}

export interface MetricSummary {
  key: string;
  label: string;
  level: MetricDef["level"];
  description: string;
  n: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  nonZero: number;
  buckets: Bucket[];
}

export interface Summary {
  metricVersion: number;
  generatedAt: string;
  schemaUsed: boolean;
  documents: number;
  parseErrors: number;
  documentsWithValidationErrors: number | null;
  operations: { total: number; query: number; mutation: number; subscription: number; anonymous: number };
  operationsUsingTypeIntrospection: number;
  operationsUsingSchemaIntrospection: number;
  operationsWithTruncatedExpansion: number;
  metrics: MetricSummary[];
}

export function summarize(
  results: { id: string; stats: DocumentStats }[],
  { schemaUsed, targetBuckets = 20 }: { schemaUsed: boolean; targetBuckets?: number },
): Summary {
  const allOps = results.flatMap((r) => r.stats.ops.map((o) => ({ doc: r.stats, op: o })));
  const validDocs = results.filter(r => r.stats.validationErrors === 0 && !r.stats.parseError);
  const validOps = allOps.filter(({ doc }) => doc.validationErrors === 0);
  const metrics: MetricSummary[] = [];

  for (const m of METRICS) {
    if (m.needsSchema && !schemaUsed) continue;
    const values: number[] = [];
    if (m.level === "document") {
      for (const r of validDocs) push(values, m.get(r.stats));
    } else {
      for (const { doc, op } of validOps) {
        if (m.opType && op.type !== m.opType) continue;
        const merged = ["rootFields", "maxFieldsPerSelectionSet", "mutationRootFields"].includes(m.key);
        if (merged ? !op.mergedMeasurementComplete : op.expansionTruncated && m.key !== "totalVariables") continue;
        push(values, m.get(doc, op));
      }
    }
    if (!values.length) continue;
    metrics.push({ key: m.key, label: m.label, level: m.level, description: m.description, ...describe(values, targetBuckets) });
  }

  const docs = results.map((r) => r.stats);
  return {
    metricVersion,
    generatedAt: new Date().toISOString(),
    schemaUsed,
    documents: docs.length,
    parseErrors: docs.filter((d) => d.parseError).length,
    documentsWithValidationErrors: schemaUsed ? docs.filter((d) => (d.validationErrors ?? 0) > 0).length : null,
    operations: {
      total: allOps.length,
      query: allOps.filter((o) => o.op.type === "query").length,
      mutation: allOps.filter((o) => o.op.type === "mutation").length,
      subscription: allOps.filter((o) => o.op.type === "subscription").length,
      anonymous: allOps.filter((o) => o.op.name === null).length,
    },
    operationsUsingTypeIntrospection: allOps.filter((o) => o.op.typeIntrospectionFields > 0).length,
    operationsUsingSchemaIntrospection: allOps.filter((o) => o.op.schemaIntrospectionFields > 0).length,
    operationsWithTruncatedExpansion: allOps.filter((o) => o.op.expansionTruncated).length,
    metrics,
  };
}

function push(arr: number[], v: number | null) {
  if (v !== null && Number.isFinite(v)) arr.push(v);
}

function describe(values: number[], targetBuckets: number) {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  // Nearest-rank percentile: the smallest value with at least p% of observations at or below it.
  const pct = (p: number) => v[Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1))];
  return {
    n,
    min: v[0],
    max: v[n - 1],
    mean: round(v.reduce((a, b) => a + b, 0) / n),
    p50: pct(50),
    p90: pct(90),
    p95: pct(95),
    p99: pct(99),
    nonZero: v.filter((x) => x !== 0).length,
    buckets: histogram(v, targetBuckets),
  };
}

/** Integer histogram. Width 1 when the range is small, otherwise a "nice" width (1/2/5 × 10^k). */
export function histogram(sorted: number[], targetBuckets = 20): Bucket[] {
  const n = sorted.length;
  const min = sorted[0];
  const max = sorted[n - 1];
  const width = max - min + 1 <= targetBuckets + 5 ? 1 : niceWidth((max - min + 1) / targetBuckets);
  const start = Math.floor(min / width) * width;
  const buckets: Bucket[] = [];
  for (let from = start; from <= max; from += width) buckets.push({ from, to: from + width - 1, count: 0, cumulativePct: 0 });
  for (const x of sorted) buckets[Math.floor((x - start) / width)].count++;
  let running = 0;
  for (const b of buckets) {
    running += b.count;
    b.cumulativePct = round((running / n) * 100);
  }
  return buckets;
}

function niceWidth(raw: number): number {
  const exp = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * exp >= raw) return Math.max(1, m * exp);
  return 10 * exp;
}

const round = (x: number) => Math.round(x * 100) / 100;
