import { test } from "node:test";
import assert from "node:assert/strict";
import { histogram, summarize } from "../src/aggregate.js";
import type { DocumentStats } from "../src/analyze.js";

function doc(ops: Partial<import("../src/analyze.js").OperationStats>[]): DocumentStats {
  return {
    lexical: { bytes: 10, lines: 1, tokens: 5, ignoredTokens: 1, ignoredBytes: 1, comments: 0, commentBytes: 0, commas: 0 },
    parseError: null,
    operations: ops.length,
    queries: ops.length,
    mutations: 0,
    subscriptions: 0,
    anonymousOperations: 0,
    fragmentDefinitions: 0,
    unusedFragments: 0,
    directiveUsagesWritten: 0,
    validationErrors: null,
    validationMessages: [],
    ops: ops.map((o) => ({
      name: null,
      type: "query",
      rootFields: 1,
      maxFieldDepth: 1,
      maxSelectionSetDepth: 1,
      maxListFieldDepth: null,
      maxSelfReferentialDepth: null,
      maxFieldsPerSelectionSet: 1,
      maxSelectionsPerSelectionSet: 1,
      maxAliasesPerField: 0,
      totalFields: 1,
      totalAliases: 0,
      totalFragmentSpreads: 0,
      totalInlineFragments: 0,
      totalVariables: 0,
      totalFragments: 0,
      totalDirectiveUsages: 0,
      totalSkipIncludeUsages: 0,
      uniqueSkipIncludeUsages: 0,
      literalArguments: 0,
      typeIntrospectionFields: 0,
      schemaIntrospectionFields: 0,
      typenameFields: 0,
      deprecatedFieldUsages: null,
      unknownFields: null,
      expansionTruncated: false,
      ...o,
    })),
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
  const summary = summarize(results, { schemaUsed: false });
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
  const summary = summarize(results, { schemaUsed: false });
  const m = summary.metrics.find((m) => m.key === "mutationRootFields")!;
  assert.equal(m.n, 1);
  assert.equal(m.max, 7);
});
