import { test } from "node:test";
import assert from "node:assert/strict";
import { histogram, summarize } from "../src/aggregate.ts";
import { analyzeDocument, type DocumentStats } from "../src/analyze.ts";
import { buildSchema } from "graphql";

function doc(ops: Partial<import("../src/analyze.ts").OperationStats>[]): DocumentStats {
  const base = analyzeDocument("{ id }", {schema: buildSchema("type Query { id: ID }")});
  return {
    ...base,
    operations: ops.length,
    ops: ops.map(o => ({ ...base.ops[0], ...o })),
  };
}

test("histogram buckets a sorted array and tracks cumulative percent", () => {
  const buckets = histogram([1, 1, 2, 3, 3, 3, 5], 20);
  const total = buckets.reduce((a, b) => a + b.count, 0);
  assert.equal(total, 7);
  assert.equal(buckets[buckets.length - 1].cumulativePct, 100);
  // Buckets cover the full value range with no gaps or overlaps.
  for (let i = 1; i < buckets.length; i++) assert.equal(buckets[i].from, buckets[i - 1].to + 1);
});

test("histogram handles a single repeated value without dividing by zero", () => {
  const buckets = histogram([4, 4, 4], 20);
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].count, 3);
  assert.equal(buckets[0].cumulativePct, 100);
});

test("summarize computes nearest-rank percentiles", () => {
  const results = Array.from({ length: 10 }, (_, i) => ({ id: `${i}`, stats: doc([{ totalFields: i + 1 }]) }));
  const summary = summarize(results, { schemaUsed: true });
  const m = summary.metrics.find((m) => m.key === "totalFields")!;
  assert.equal(m.min, 1);
  assert.equal(m.max, 10);
  assert.equal(m.p50, 5);
});

test("schema-only metrics are omitted entirely when no schema was used", () => {
  const results = [{ id: "a", stats: doc([{}]) }];
  const summary = summarize(results, { schemaUsed: false });
  assert.ok(!summary.metrics.some((m) => m.key === "maxListFieldDepth"));
});

test("mutation-only root-field metric only counts mutation operations", () => {
  const results = [
    { id: "a", stats: doc([{ type: "query", rootFields: 3 }]) },
    { id: "b", stats: doc([{ type: "mutation", rootFields: 7 }]) },
  ];
  const summary = summarize(results, { schemaUsed: true });
  const m = summary.metrics.find((m) => m.key === "mutationRootFields")!;
  assert.equal(m.n, 1);
  assert.equal(m.max, 7);
});

test("summary uses a metric's own completeness and validation status", () => {
  const schema = buildSchema("type Query { child: Query id: ID }");
  const sources = [
    analyzeDocument("{ child { id } }", {schema}),
    analyzeDocument("{ child { id } }", {schema, expansionBudget: 1}),
    analyzeDocument("{ id }"),
    analyzeDocument("{ missing }", {schema}),
  ];
  const summary = summarize(sources.map((stats, i) => ({id: String(i), stats})), {schemaUsed: true});
  assert.equal(summary.metrics.find(m => m.key === "maxFieldDepth")?.n, 1);
  assert.equal(summary.metrics.find(m => m.key === "totalVariables")?.n, 2);
  assert.equal(summary.metrics.find(m => m.key === "rootFields")?.n, 1);
  assert.equal(summary.metrics.find(m => m.key === "bytes")?.n, 2);
});
