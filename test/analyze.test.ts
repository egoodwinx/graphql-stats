import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSchema } from "graphql";
import { analyzeDocument } from "../src/analyze.ts";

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
  assert.equal(op.maxFieldDepth, 3);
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

test("aliased __typename adds no field depth", () => {
  const { ops } = analyzeDocument('{ user(id: "1") { kind: __typename } }', { schema });
  assert.equal(ops[0].maxFieldDepth, 1);
  assert.equal(ops[0].typenameFields, 1);
});

test("merged breadth combines subselections of repeated response names", () => {
  const doc = '{ user(id: "1") { id } user(id: "1") { name } }';
  const { ops, validationErrors } = analyzeDocument(doc, { schema });
  assert.equal(validationErrors, 0);
  assert.equal(ops[0].rootFields, 1);
  assert.equal(ops[0].maxFieldsPerSelectionSet, 2);
});

test("merged breadth counts mutually exclusive type branches separately", () => {
  const unionSchema = buildSchema(`
    type Query { animal: Animal }
    union Animal = Cat | Dog
    type Cat { fur: String }
    type Dog { bark: String }
  `);
  const doc = "{ animal { ... on Cat { fur } ... on Dog { bark } } }";
  const { ops, validationErrors } = analyzeDocument(doc, { schema: unionSchema });
  assert.equal(validationErrors, 0);
  assert.equal(ops[0].maxFieldsPerSelectionSet, 1);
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
  assert.equal(generous.maxFieldDepth, 31); // user + 30 nested friends
});

test("field depth counts only non-leaves, selection-set depth includes fragment sets", () => {
  const cases = [
    ["{ version }", 0, 1],
    ["{ viewer { name } }", 1, 2],
    ["{ viewer { ...A } } fragment A on User { ...B } fragment B on User { name }", 1, 4],
    ["{ lookup(input: { nested: { id: 1 } }) }", 0, 1],
  ] as const;
  for (const [source, fields, sets] of cases) {
    const op = analyzeDocument(source).ops[0];
    assert.equal(op.maxFieldDepth, fields);
    assert.equal(op.maxSelectionSetDepth, sets);
    assert.ok(op.maxSelectionSetDepth >= op.maxFieldDepth + 1);
  }
});

test("two conditions on one selection count twice even with a shared variable", () => {
  const op = analyzeDocument('query Q($x: Boolean!) { id @skip(if: $x) @include(if: $x) }').ops[0];
  assert.equal(op.conditionalDirectiveCount, 2);
  assert.equal(op.maxConditionalDirectiveDepth, 2);
  assert.equal(op.conditionVariableCount, 1);
});

test("list-depth profiles count fields before crossing lists, including leaf lists", () => {
  const schema = buildSchema("type Query { items: [Item] } type Item { id: ID, matrix: [[Int]] }");
  const op = analyzeDocument("{ items { id matrix } }", { schema }).ops[0];
  assert.deepEqual(op.fieldCountByListDepth, [1, 2, 0]);
  assert.deepEqual(op.maxSelectionSetDepthByListDepth, [1, 2, null]);
  assert.equal(op.maxListFieldDepth, 2);
  assert.equal(op.shape.maxCumulativeListWrappers, 3);
});

test("literal conditions filter merged fields while variable conditions remain possible", () => {
  const op = analyzeDocument('query Q($x: Boolean!) { user(id:"1") { id name @skip(if:true) a:name @include(if:$x) } }', {schema}).ops[0];
  assert.equal(op.totalFields, 4);
  assert.equal(op.maxFieldsPerSelectionSet, 2);
  assert.equal(op.maxMergedFieldCount, 3);
});

test("validation error counts exclude the stop diagnostic", () => {
  const bad = Array.from({length: 105}, (_, i) => "missing" + i).join(" ");
  const stats = analyzeDocument("{ " + bad + " }", {schema});
  assert.equal(stats.validationErrors, 100);
  assert.equal(stats.validationErrorsTruncated, true);
});

test("expanded shapes preserve literal, fragment, path and typed measurements", () => {
  const schema = buildSchema(`
    input Filter { owner: ID }
    type Query { user: User }
    type User { id: ID, friends(first: Int = 5, last: Int, filter: Filter): [User] }
  `);
  const doc = `query Q($id: ID = "1") { user { ...F ...F } }
    fragment F on User { friends(first: 3, filter: {owner: $id}) { friends { id } } }`;
  const { ops, validationErrors } = analyzeDocument(doc, {schema});
  assert.equal(validationErrors, 0);
  const op = ops[0];
  assert.equal(op.shape.writtenFieldCount, 4);
  assert.equal(op.shape.maxOccurrencesPerResponsePath, 2);
  assert.equal(op.shape.fragmentFieldOccurrenceCount, 6);
  assert.equal(op.maxMergedFieldCount, 4);
  assert.equal(op.shape.maxCoordinateRepetitions, 1);
  assert.equal(op.shape.maxPaginatedFieldDepth, 2);
  assert.equal(op.shape.literalPageSizeCount, 2);
  assert.equal(op.shape.defaultedPageSizeCount, 2);
  assert.equal(op.shape.missingPageSizeCount, 4);
  assert.equal(op.shape.maxLiteralPageSize, 3);
  assert.equal(op.shape.variableUseCount, 2);
  assert.equal(op.shape.mixedArgumentCount, 2);
  assert.equal(op.shape.constantArgumentCount, 2);
  assert.equal(op.shape.defaultedVariableDefinitionCount, 1);
});

test("abstract selection depth counts interface and union returns on a single expanded path", () => {
  const schema = buildSchema(`
    interface Node { id: ID! }
    type Item implements Node { id: ID!, group: Group }
    type Group { results: [Result!]! }
    union Result = Item
    type Query { node: Node, item: Item }
  `);
  const source = `
    query Nested { node { ...Details } sibling: node { id } }
    fragment Details on Node { ... on Item { group { results { __typename } } } }
    query Concrete { item { ... on Node { id } } }
  `;
  const stats = analyzeDocument(source, { schema });
  assert.equal(stats.validationErrors, 0);
  assert.deepEqual(stats.ops.map(op => op.maxAbstractSelectionDepth), [2, 0]);
  assert.equal(analyzeDocument(source).ops[0].maxAbstractSelectionDepth, null);
});
