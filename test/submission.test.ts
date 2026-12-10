import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("public CLI dataset supports joint policies across schemas using only opaque IDs", t => {
  const dir = mkdtempSync(join(tmpdir(), "graphql-stats-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const roots = ["alpha", "beta", "schemaless"].map(name => join(dir, name));
  roots.forEach(root => mkdirSync(root));
  for (const [i, root] of roots.slice(0, 2).entries()) {
    writeFileSync(join(root, "schema.graphqls"), "type Query { secretField: Item } type Item { id: ID, ids: [[ID]] }" + " ".repeat(i));
  }
  const multi = "query SecretOne { secretField { alias: id } } query SecretTwo { __typename }";
  writeFileSync(join(roots[0], "same.graphql"), multi);
  writeFileSync(join(roots[0], "duplicate.graphql"), multi);
  writeFileSync(join(roots[1], "same.graphql"), "{ secretField { id } }");
  writeFileSync(join(roots[1], "invalid.graphql"), "{ badField }");
  writeFileSync(join(roots[1], "malformed.graphql"), "{ %é");
  writeFileSync(join(roots[2], "same.graphql"), multi);
  const out = join(dir, "out");
  const run = () => execFileSync(process.execPath, ["src/cli.ts", ...roots, "--nearest-schema", "--out", out], {
    env: {...process.env, GRAPHQL_STATS_KEY: "private-test-key"},
  });
  run();
  const read = (file: string) => readFileSync(join(out, file), "utf8");
  const raw = read("public.json");
  const data = JSON.parse(raw);
  assert.equal(data.schemas.length, 2);
  assert.ok(data.schemas.every((s: any) => s.maxReturnTypeListDepth === 2));
  for (const row of data.documents) assert.equal(Object.keys(row)[0], "_documentId");
  for (const row of data.operations) assert.deepEqual(Object.keys(row).slice(0, 2), ["_documentId", "_operationId"]);
  const schemaIds = new Set(data.schemas.map((s: any) => s.schemaId));
  for (const id of schemaIds) assert.match(String(id), /^[0-9a-f]{16}$/);
  for (const row of data.documents) {
    assert.match(row._documentId, /^[0-9a-f]{16}$/);
    if (row.schemaId !== null) assert.ok(schemaIds.has(row.schemaId));
  }
  for (const row of data.operations) assert.match(row._operationId, /^[0-9a-f]{128}$/);
  assert.equal(data.documents.length, 5);
  assert.equal(data.operations.length, 6);
  assert.equal(new Set(data.operations.map((o: any) => o._operationId)).size, 6);
  assert.doesNotMatch(raw, /SecretOne|secretField|badField|alpha|same\.graphql|private-test-key/);
  const docs = data.documents.filter((d: any) => d.validationStatus === "valid");
  const schemaFor = new Map(docs.map((d: any) => [d._documentId, d.schemaId]));
  const valid = data.operations.filter((o: any) => schemaFor.has(o._documentId));
  const any = valid.filter((o: any) => o.maxFieldDepth > 0 || o.aliasOccurrenceCount > 0);
  const both = valid.filter((o: any) => o.maxFieldDepth > 0 && o.aliasOccurrenceCount > 0);
  assert.deepEqual([valid.length, any.length, both.length, new Set(any.map((o: any) => schemaFor.get(o._documentId))).size], [3, 2, 1, 2]);
  assert.equal(data.documents.find((d: any) => d.validationStatus === "parseFailure").documentByteLength, 5);
  assert.equal(JSON.parse(read("summary.json")).metrics.find((m: any) => m.key === "maxFieldDepth").n, 3);
  run();
  assert.equal(read("public.json"), raw);
});
