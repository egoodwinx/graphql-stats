# graphql-query-stats

Static metrics for GraphQL documents: depth, breadth, aliases, directives, introspection use and parse cost.
Point it at a folder of queries (optionally with a schema) and it writes histograms and percentiles you can use to
choose limits, e.g. "a max depth of 8 allows 99.5% of real operations".

Its only runtime dependency is `graphql`. It needs Node 18+.

## Usage

```sh
npm install

# A folder (recursive) → report.html, summary.json, documents.csv, operations.csv
npm run stats -- ./queries --schema ./schema.graphqls --out ./out

# One document → JSON on stdout
npm run stats -- --query 'query { me { id } }' --schema ./schema.graphqls
cat query.graphql | npm run stats -- --stdin
```

Or `npm run build`, then run `node dist/cli.js …` or the `graphql-query-stats` bin.

**Inputs**
- `*.graphql` / `*.gql`: one document per file.
- `*.json`: persisted-query manifests, in either Apollo's format (`{"operations":[{"id","body"}]}`) or a flat
  `{"<hash>": "<query>"}` map (Relay, most APQ dumps). Any other JSON is skipped with a warning.

**Schema** (`--schema`, can be repeated): an SDL file, a folder of `*.graphqls`, or an introspection result (`.json`).
Unknown directives such as federation's `@key` are tolerated. A schema adds list depth, self-referential depth,
deprecated field usage and validation. Without one, those metrics are left out.

**Per-folder schemas** (`--nearest-schema`): gives each document the nearest `schema.graphqls`, or the only
`*.graphqls` file, found in its own folder or a parent folder. Use this for corpora where each test folder has
its own schema, such as `graphql-conformance/corpus`. Documents with no schema nearby fall back to `--schema`.
If a schema crashes graphql-js 16 because an input field's default value refers to its own type, the schema is
reloaded without those input-field defaults. They don't affect any metric.

```sh
npm run stats -- ./graphql-conformance/corpus --nearest-schema --out ./out-conformance
```

**Options**: `--out <dir>` (default `query-stats-out`), `--buckets <n>` (target histogram buckets, default 20).

As a library:

```ts
import { analyzeDocument } from "graphql-query-stats";
const stats = analyzeDocument(queryString, { schema }); // schema optional
```

## Outputs

| File | Contents |
|---|---|
| `report.html` | One histogram per metric with p50/p90/p95/p99/max. Hover a bar to see its count and the cumulative %. Each chart has a table view. |
| `summary.json` | The same data in machine-readable form: percentiles plus histogram buckets with cumulative %. |
| `operations.csv` | One row per operation, with every operation metric. |
| `documents.csv` | One row per document: parse-cost metrics, counts, the first parse or validation error. |

## Metrics

**How metrics are counted.** Operation metrics are measured with every fragment spread **expanded in place**,
because that's what the server executes. A fragment spread twice counts twice. If expansion exceeds
1,000,000 visited nodes (for example, a fragment that spreads another fragment repeatedly, many levels
deep), the operation is marked `expansionTruncated` and its totals become lower bounds.

### Parse cost (per document)
| Metric | Definition |
|---|---|
| `bytes` | UTF-8 size |
| `lines` | Line count. `\r\n` counts once; a trailing newline doesn't add a line |
| `tokens` | Lexical tokens excluding comments, the same thing graphql-js `parse(…, { maxTokens })` limits |
| `ignoredTokens` | Spec "ignored tokens": each whitespace char, line terminator, comma and comment |
| `ignoredBytes` | Bytes taken up by ignored tokens. High values mean the document isn't minified |
| `comments`, `commentBytes`, `commas` | As named |

Document-level counts are also reported: operations (by type and anonymous), fragment definitions, unused fragments,
directives as written, and validation errors.

### Depth (per operation)
| Metric | Definition |
|---|---|
| `maxFieldDepth` | Fields from the root to the deepest leaf. The root field is 1. `__typename` doesn't add depth |
| `maxSelectionSetDepth` | Selection set nesting. Inline fragments and fragment spreads also add a level |
| `maxListFieldDepth` † | Most list-returning fields on one path. This chain multiplies response size |
| `maxSelfReferentialDepth` † | Most times one type recurs on a path. `user { friends { friends } }` = 2; 0 means no recursion |

### Breadth (per operation)
| Metric | Definition |
|---|---|
| `rootFields` | Distinct root response keys. Reported separately for mutations, whose root fields run serially |
| `maxFieldsPerSelectionSet` | Most distinct response keys in one selection set **after merging fragment spreads and inline fragments** |
| `maxSelectionsPerSelectionSet` | Most selections written directly in one set (fields, spreads and inline fragments, not merged) |
| `maxAliasesPerField` | Most distinct aliases one field gets in one merged selection set (`a: x b: x c: x` = 3). This is the alias-amplification signal |

### Totals (per operation, expanded)
`totalFields`, `totalAliases`, `totalFragmentSpreads`, `totalInlineFragments`, `totalFragments` (distinct fragment
definitions used), `totalVariables` (variable definitions), `totalDirectiveUsages`, `totalSkipIncludeUsages`,
`uniqueSkipIncludeUsages` (distinct directive + `if` value pairs, so `@skip(if: $a)`, `@skip(if: true)` and
`@include(if: $a)` are three signatures), and `literalArguments` (arguments with hard-coded values instead of
variables).

### Introspection and schema
`typeIntrospectionFields` (`__type`), `schemaIntrospectionFields` (`__schema`), `typenameFields` (`__typename`),
`deprecatedFieldUsages` †, `unknownFields` † (fields missing from the schema).

† needs `--schema`.

## Reading the results

- **Setting limits:** use p99 or max from the clean set of queries, plus some headroom, as the limit for depth,
  aliases, root fields, tokens and so on. The cumulative % on each bar shows what share of operations a given
  limit would allow.
- **Response-size risk:** high `maxListFieldDepth` combined with high `maxSelfReferentialDepth`.
- **Batching or abuse patterns:** `maxAliasesPerField` > 1 and mutation `rootFields` > 1.
- **Persisted-document hygiene:** `literalArguments`, `ignoredBytes`, `comments`, `unusedFragments`,
  validation errors.

## Development

```sh
npm test          # node:test suite; expected values are worked out by hand in the test file
npm run typecheck
```
