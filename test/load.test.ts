import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { introspectionFromSchema } from "graphql";
import { loadDocuments, loadSchema, findNearestSchema } from "../src/load.ts";

function withTmpDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "gqs-test-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("loads one document per .graphql/.gql file in a folder", () => {
  withTmpDir((dir) => {
    writeFileSync(join(dir, "a.graphql"), "query A { a }");
    writeFileSync(join(dir, "b.gql"), "query B { b }");
    writeFileSync(join(dir, "notes.txt"), "ignore me");
    const { docs, warnings } = loadDocuments([dir]);
    assert.equal(docs.length, 2);
    assert.equal(warnings.length, 0);
    assert.deepEqual(docs.map((d) => d.id).sort(), ["a.graphql", "b.gql"]);
  });
});

test("Apollo-style manifests expand to one document per operation", () => {
  withTmpDir((dir) => {
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({ operations: [{ id: "1", body: "query A { a }" }, { id: "2", body: "query B { b }" }] }),
    );
    const { docs } = loadDocuments([dir]);
    assert.equal(docs.length, 2);
    assert.ok(docs.some((d) => d.id === "manifest.json#1"));
  });
});

test("Apollo-style manifests keep valid ops even when one op has no body", () => {
  withTmpDir((dir) => {
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({ operations: [{ id: "1", body: "query A { a }" }, { id: "2" }] }),
    );
    const { docs } = loadDocuments([dir]);
    assert.equal(docs.length, 1);
    assert.equal(docs[0].id, "manifest.json#1");
  });
});

test("flat {hash: query} manifests are detected and loaded", () => {
  withTmpDir((dir) => {
    writeFileSync(join(dir, "persisted.json"), JSON.stringify({ h1: "query A { a }", h2: "query B { b }" }));
    const { docs } = loadDocuments([dir]);
    assert.equal(docs.length, 2);
  });
});

test("a single malformed query in a flat manifest no longer discards the whole file", () => {
  withTmpDir((dir) => {
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({ good1: "query { a }", good2: "query { b }", bad: "not graphql {{{" }),
    );
    const { docs, warnings } = loadDocuments([dir]);
    assert.equal(docs.length, 3);
    assert.equal(warnings.length, 0);
    const bad = docs.find((d) => d.id === "manifest.json#bad")!;
    assert.equal(bad.body, "not graphql {{{");
  });
});

test("JSON that isn't a manifest (e.g. a variables file) is skipped with a warning", () => {
  withTmpDir((dir) => {
    writeFileSync(join(dir, "vars.json"), JSON.stringify({ id: "123" }));
    const { docs, warnings } = loadDocuments([dir]);
    assert.equal(docs.length, 0);
    assert.equal(warnings.length, 1);
  });
});

test("the schema path is excluded from the documents it's loaded alongside", () => {
  withTmpDir((dir) => {
    const schemaPath = join(dir, "schema.graphqls");
    writeFileSync(schemaPath, "type Query { a: String }");
    writeFileSync(join(dir, "q.graphql"), "query { a }");
    const { docs } = loadDocuments([dir], [schemaPath]);
    assert.equal(docs.length, 1);
    assert.equal(docs[0].id, "q.graphql");
  });
});

test("loadSchema builds a schema from SDL files", () => {
  withTmpDir((dir) => {
    const path = join(dir, "schema.graphqls");
    writeFileSync(path, "type Query { a: String }");
    const schema = loadSchema([path]);
    assert.ok(schema.getType("Query"));
  });
});

test("loadSchema builds a schema from an introspection JSON result", () => {
  withTmpDir((dir) => {
    const sdlPath = join(dir, "schema.graphqls");
    writeFileSync(sdlPath, "type Query { a: String }");
    const schema = loadSchema([sdlPath]);
    const introspection = introspectionFromSchema(schema);
    const jsonPath = join(dir, "schema.json");
    writeFileSync(jsonPath, JSON.stringify({ data: introspection }));
    const rebuilt = loadSchema([jsonPath]);
    assert.ok(rebuilt.getType("Query"));
  });
});

test("findNearestSchema walks up to the nearest schema.graphqls", () => {
  withTmpDir((dir) => {
    writeFileSync(join(dir, "schema.graphqls"), "type Query { a: String }");
    const sub = join(dir, "nested");
    mkdirSync(sub);
    writeFileSync(join(sub, "q.graphql"), "query { a }");
    const found = findNearestSchema(join(sub, "q.graphql"), dir);
    assert.equal(found, join(dir, "schema.graphqls"));
  });
});

test("findNearestSchema returns undefined when nothing is found within the root", () => {
  withTmpDir((dir) => {
    writeFileSync(join(dir, "q.graphql"), "query { a }");
    const found = findNearestSchema(join(dir, "q.graphql"), dir);
    assert.equal(found, undefined);
  });
});

test("schema directories accept only .graphqls SDL and are excluded from document discovery", () => {
  withTmpDir(dir => {
    const sdl = join(dir, "schema");
    mkdirSync(sdl);
    writeFileSync(join(sdl, "schema.graphqls"), "type Query { x: Int }");
    writeFileSync(join(sdl, "old.graphql"), "type Legacy { y: ID }");
    writeFileSync(join(dir, "query.graphql"), "{ x }");
    assert.equal(loadSchema([sdl]).getType("Legacy"), undefined);
    assert.throws(() => loadSchema([join(sdl, "old.graphql")]), /\.graphqls/);
    assert.deepEqual(loadDocuments([dir, join(sdl, "old.graphql")], [sdl]).docs.map(d => d.id), ["query.graphql"]);
  });
});
