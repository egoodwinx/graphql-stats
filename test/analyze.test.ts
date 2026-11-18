import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSchema } from "graphql";
import { analyzeDocument } from "../src/analyze.js";

const schema = buildSchema(`
  type Query { user(id: ID!): User }
  type User { id: ID!, name: String, friends: [User!]! }
`);

test("parse errors are reported without throwing", () => {
  const stats = analyzeDocument("query { a(");
  assert.ok(stats.parseError);
  assert.equal(stats.ops.length, 0);
});

test("depth, list-depth, self-referential-depth, aliases and literal args on a nested query", () => {
  const doc = `
    query Deep {
      user(id: "1") {
        id
        friends {
          id
          friends {
            id
            name: name
            n2: name
          }
        }
      }
    }
  `;
  const { ops } = analyzeDocument(doc, { schema });
  const op = ops[0];
  assert.equal(op.maxFieldDepth, 4);
  assert.equal(op.maxSelectionSetDepth, 4);
  assert.equal(op.maxListFieldDepth, 2); // friends -> friends, both list fields
  assert.equal(op.maxSelfReferentialDepth, 2); // User appears via user, friends, friends
  assert.equal(op.maxAliasesPerField, 2); // name aliased twice in the innermost set
  assert.equal(op.maxFieldsPerSelectionSet, 3); // id, name, n2
  assert.equal(op.totalFields, 8);
  assert.equal(op.totalAliases, 2);
  assert.equal(op.literalArguments, 1);
  assert.equal(op.rootFields, 1);
});

test("fragment spreads are expanded and merged into the owning selection set", () => {
  const doc = `
    query WithFragment {
      user(id: "1") {
        ...Common
        name
      }
    }
    fragment Common on User { id }
  `;
  const { ops } = analyzeDocument(doc, { schema });
  const op = ops[0];
  assert.equal(op.totalFragmentSpreads, 1);
  assert.equal(op.totalFragments, 1);
  assert.equal(op.maxFieldsPerSelectionSet, 2); // id (via fragment) + name, merged
});

test("unused fragments are counted at the document level", () => {
  const doc = `
    query Q { user(id: "1") { id } }
    fragment Unused on User { name }
  `;
  const stats = analyzeDocument(doc);
  assert.equal(stats.fragmentDefinitions, 1);
  assert.equal(stats.unusedFragments, 1);
});

test("@skip/@include usages are counted and deduplicated by signature", () => {
  const doc = `
    query Q($a: Boolean!) {
      user(id: "1") {
        id @skip(if: $a)
        name @skip(if: $a)
        friends @include(if: true) { id }
      }
    }
  `;
  const { ops } = analyzeDocument(doc, { schema });
  const op = ops[0];
  assert.equal(op.totalSkipIncludeUsages, 3);
  assert.equal(op.uniqueSkipIncludeUsages, 2); // @skip(if: $a) repeats, @include(if: true) is distinct
});

test("schema-aware metrics are null without a schema and populated with one", () => {
  const doc = `query Q { user(id: "1") { id } }`;
  const withoutSchema = analyzeDocument(doc).ops[0];
  assert.equal(withoutSchema.maxListFieldDepth, null);
  assert.equal(withoutSchema.deprecatedFieldUsages, null);

  const withSchema = analyzeDocument(doc, { schema }).ops[0];
  assert.equal(withSchema.maxListFieldDepth, 0);
  assert.equal(withSchema.deprecatedFieldUsages, 0);
});

test("unknown fields are flagged only when a schema is given", () => {
  const doc = `query Q { user(id: "1") { nope } }`;
  const { ops } = analyzeDocument(doc, { schema });
  assert.equal(ops[0].unknownFields, 1);
});

test("a tiny expansion budget truncates deep nesting instead of exploring every level", () => {
  const nested = "friends { ".repeat(30) + "id" + " }".repeat(30);
  const doc = `query Q { user(id: "1") { ${nested} } }`;
  const { ops } = analyzeDocument(doc, { schema, expansionBudget: 10 });
  assert.equal(ops[0].expansionTruncated, true);

  const generous = analyzeDocument(doc, { schema, expansionBudget: 10_000 }).ops[0];
  assert.equal(generous.expansionTruncated, false);
  assert.equal(generous.maxFieldDepth, 32); // user + 30 nested friends + the leaf id
});
