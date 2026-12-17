import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
  const run = () => execFileSync(process.execPath, ["src/cli.ts", "--id-key", "private-test-key", ...roots, "--nearest-schema", "--out", out, "--source-kind", "mixed", "--sample-window", "unknown", "--selection", "All fixtures"]);
  run();
  const read = (file: string) => readFileSync(join(out, file), "utf8");
  assert.deepEqual(readdirSync(join(out, "public")), ["public.json"]);
  assert.deepEqual(readdirSync(join(out, "private")).sort(), ["documents.csv", "operations.csv", "report.html", "summary.json"]);
  const raw = read("public/public.json");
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
  assert.equal(JSON.parse(read("private/summary.json")).metrics.find((m: any) => m.key === "maxFieldDepth").n, 3);
  run();
  assert.equal(read("public/public.json"), raw);
});

test("batch CLI requires context, requires an explicit key, and can skip sensitive measurements", t => {
  const dir = mkdtempSync(join(tmpdir(), "graphql-stats-settings-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const schema = join(dir, "schema.graphqls");
  const file = join(dir, "query.gql");
  writeFileSync(schema, "type Query { users(first: Int): [ID] }");
  writeFileSync(file, "{ users(first: 37) }");
  const env = {...process.env, GRAPHQL_STATS_KEY: "ignored-legacy-key", XDG_CONFIG_HOME: join(dir, "config")};
  const run = (...flags: string[]) => execFileSync(process.execPath, ["src/cli.ts", file, "--schema", schema, "--out", dir, ...flags], {env, stdio: "pipe"});
  assert.throws(() => run(), /Supply --id-key/);
  assert.throws(() => run("--id-key", ""), /Supply --id-key/);
  const key = ["--id-key", "fixture-key"];
  assert.throws(() => run(...key), /Supply --source-kind/);
  assert.throws(() => run(...key, "--source-kind", "invalid"), /Supply --source-kind/);
  assert.throws(() => run(...key, "--source-kind", "client"), /Supply --sample-window/);
  assert.throws(() => run(...key, "--source-kind", "client", "--sample-window", "unknown"), /Supply --selection/);
  const flags = ["--source-kind", "client", "--sample-window", "not-applicable", "--selection", "fixtures"];
  const read = () => JSON.parse(readFileSync(join(dir, "public/public.json"), "utf8"));
  run(...key, ...flags);
  const full = read();
  assert.equal(full.operations[0].maxLiteralPageSize, 37);
  run(...key, ...flags, "--omit-sensitive");
  const reduced = read();
  assert.equal(reduced.sensitiveMetricsOmitted, true);
  assert.equal(reduced.operations[0].maxLiteralPageSize, null);
  assert.deepEqual(reduced.schemas, [{schemaId: full.schemas[0].schemaId}]);
  assert.equal(reduced.operations[0]._operationId, full.operations[0]._operationId);
  assert.equal(reduced.documents[0]._documentId, full.documents[0]._documentId);
  run("--id-key", "another-key", ...flags);
  assert.notEqual(read().schemas[0].schemaId, full.schemas[0].schemaId);
  assert.ok(!readdirSync(dir).includes("config"));
});
