# graphql-query-stats

Static metrics for GraphQL documents: depth, breadth, aliases, directives, introspection use and parse cost.
Point it at a folder of queries (optionally with a schema) and it writes histograms and percentiles you can use to
choose limits, e.g. "a max depth of 8 allows 99.5% of real operations".

Its only runtime dependency is `graphql`. It needs Node 22.18 or later.

## Usage

```sh
npm install

# A folder (recursive); prompts for sampling context in a terminal
npm run stats -- --id-key "$MY_STATS_KEY" ./queries --schema ./schema.graphqls --out ./out

# One document → JSON on stdout
npm run stats -- --query 'query { me { id } }' --schema ./schema.graphqls
cat query.graphql | npm run stats -- --stdin
```

Or `npm run build`, then run `node dist/cli.js …` or the `graphql-query-stats` bin.

**Inputs**
- `*.graphql` / `*.gql`: one document per file.
- `*.json`: persisted-query manifests, in either Apollo's format (`{"operations":[{"id","body"}]}`) or a flat
  `{"<hash>": "<query>"}` map (Relay, most APQ dumps). Any other JSON is skipped with a warning.

**Schema** (`--schema`, can be repeated): a `*.graphqls` SDL file or a folder containing such files. If you have an introspection result, convert it to SDL separately before running the collector.
Unknown directives such as federation's `@key` are tolerated. A schema adds list depth, self-referential depth,
deprecated field usage and validation. Without one, those metrics are left out.

**Per-folder schemas** (`--nearest-schema`): gives each document the nearest `schema.graphqls`, or the only
`*.graphqls` file, found in its own folder or a parent folder. Use this for corpora where each test folder has
its own schema, such as `graphql-conformance/corpus`. Documents with no schema nearby fall back to `--schema`.
If a schema crashes graphql-js 16 because an input field's default value refers to its own type, the schema is
reloaded without those input-field defaults. Validation then uses the reconstructed schema.

```sh
npm run stats -- --id-key "$MY_STATS_KEY" ./graphql-conformance/corpus --nearest-schema --out ./out-conformance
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
| `public/public.json` | Pseudonymous schema, document and operation measurements for review. |
| `private/report.html` | One histogram per metric with p50/p90/p95/p99/max. Hover a bar to see its count and the cumulative %. Each chart has a table view. |
| `private/summary.json` | The same data in machine-readable form: percentiles plus histogram buckets with cumulative %. |
| `private/operations.csv` | One row per operation, with local diagnostic metrics. |
| `private/documents.csv` | One row per document: parse-cost metrics, counts, the first parse or validation error. |

### Public submission

The CLI runs locally and uploads nothing. Inspect `public/public.json` before deciding whether to share it. Keep the private directory local: it contains paths, operation names and diagnostic messages. Older runs may also have left these files directly in the output directory. Share only the reviewed artifact. Its row definitions are in the [metric glossary](DESIRED_STATS.md).

**Disclosure.** These rows are pseudonymous. Someone with a candidate schema can compare its exact type, field and argument counts and recognize the linked document profiles. If an operation supplies just one literal page size, `maxLiteralPageSize` reveals its exact value. Use `--omit-sensitive` to skip collecting schema shape statistics and literal page-size values: schema rows then contain only IDs and `maxLiteralPageSize` is null. Other exact measurements, including document sizes and operation shapes, can still be distinctive. Metadata fields are public too.

**Sampling context.** Corpus runs prompt for missing values in a terminal. In a script, supply all three explicitly, for example:

```sh
npm run stats -- --id-key "$MY_STATS_KEY" ./queries --schema ./schema.graphqls --omit-sensitive \
  --source-kind client --sample-window 2026-12-01/2026-12-07 \
  --selection 'Registered documents executed at least once'
```

Source kinds are `client`, `subgraph`, `mixed`, `unknown` and `not-applicable`. The window and selection fields accept a description, `unknown` or `not-applicable`. Single-document inspection via `--query` or `--stdin` prints local diagnostics without prompting.

**Stable IDs.** Pass a private key explicitly with `--id-key` for each corpus run. The examples use a shell variable named `MY_STATS_KEY` holding your chosen secret. Reuse the same value to reproduce IDs across runs and machines. Stable keys allow anyone with two exports to link matching rows. Schema and document IDs use 16 hex characters of keyed HMAC-SHA-512 and collisions are checked within each submission. Shortening an unkeyed hash would still let others test candidate inputs. Within a window, deduplicate matching IDs before pooling overlapping runs under one key. Across independent keys, report distinct schemas per submission; identical schemas may appear in several submissions.

Join operations to documents by `_documentId`. For runtime-limit comparisons select `validationStatus === "valid"`. Expanded occurrence counts and maxima may be lower bounds when `expansionTruncated` is true. Use the list-depth profiles for paired-depth measurements only when expansion completed. Merged measurements have an independent `mergedMeasurementComplete` flag. Unknown merged measurements are null. The histogram report summarizes validated inputs; schemaless and invalid rows remain available in the public dataset. Pagination metrics use scalar Int arguments named `first` and `last`.

## Metrics

**How metrics are counted.** Operation metrics are measured with every fragment spread **expanded in place**,
for syntactic occurrence counts. Merged measurements combine compatible response keys separately. A fragment spread twice counts twice. If expansion exceeds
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
| `maxFieldDepth` | Non-leaf fields on the deepest expanded path. Leaf-only operations have depth 0 |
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
