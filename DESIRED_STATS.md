# Statistics for GraphQL Golden Path defaults

Which limits would existing operations exceed, on how many schemas, and how often would the same operation exceed several limits? Each metric below describes one document, one operation within a document, or one schema. Counts and count-based maxima are zero for an empty set unless stated otherwise. An unavailable measurement is null.

## What numbers do we collect?

The primary dataset is **one observed value for each applicable metric on each schema, document or operation**, before choosing histogram bins or limits. The two list-depth profiles retain one value per exact depth on the operation. For example, one operation might have `maxFieldDepth = 12` and `maxListFieldDepth = 1`; another might have 9 and 3. Keep those pairs intact.

- **Schema:** one row per distinct schema snapshot, identified by a pseudonymous `schemaId`.
- **Document:** one row per distinct source text per schema, with `_documentId`, `schemaId` (null if unavailable) and `validationStatus` (valid, invalid, schemaless, parse failure or undetermined).
- **Operation:** one row per included operation definition in that document, linked by `_documentId` and identified by a document-scoped `_operationId`. Each row carries equal weight, regardless of request frequency.

Record the metric-definition version, whether documents are client operations or gateway-generated subgraph operations, the sample window and selection criterion (for example, documents executed at least once in the past week). Publish measurements and opaque IDs. Keep source text, names, diagnostic messages and request frequencies private. Flag any metric that is only a lower bound.

From valid, fully measured rows the WG can derive histograms, p50/p90/p95/p99, counts above any proposed limit, and counts of distinct schemas affected. A cutoff is inclusive. For a combination of limits, count operations failing any, only one, or a particular combination. If a contributor can share only aggregates, give eligible counts and counts above common cutoffs for both operations (documents for document limits) and schemas. Include joint failure counts for the agreed policy: separate histograms cannot recover overlap.

For a depth limit of 12, the relevant value on each operation is `maxFieldDepth`: one path through 13 non-leaf fields is enough to exceed the limit. The WG can compute percentiles across those maxima later. For cost questions, `fieldCountByListDepth` preserves how many field occurrences sit beneath each number of lists.

## Document statistics

Lengths are UTF-8 bytes of the original source spelling. `{Token}`, `{Ignored}`, `{Comment}` and `{LineTerminator}` refer to the GraphQL lexical grammar. For example, one comment followed by CRLF contributes two occurrences of `{Ignored}`. A space inside a string belongs to the string token. [GraphQL specification, Source Text](https://spec.graphql.org/September2025/#sec-Source-Text)

- `documentByteLength` — Length of the entire source, measurable before parsing.
- `lexicalTokenCount` — Number of `{Token}` occurrences.
- `ignoredTokenCount` — Number of `{Ignored}` occurrences.
- `ignoredByteLength` — Sum of the lengths of all `{Ignored}` occurrences.
- `ignoredTokenFraction` — `ignoredTokenCount / (lexicalTokenCount + ignoredTokenCount)`; null for empty source.
- `maxLexicalTokenLength`, `maxCommentLength` — Greatest length of one `{Token}` or one `{Comment}`, respectively. `maxCommentLength` is 0 when the document contains no comments.
- `commentCount` — Number of `{Comment}` occurrences.
- `writtenSpreadCount`, `writtenDirectiveCount` — Named spread sites and directive applications as written anywhere in the document, counting each AST node once.
- `maxWrittenSelectionSetDepth`, `maxWrittenSelectionSetWidth` — Across operation and fragment definitions as written, greatest nesting in selection sets (outermost = 1) and most immediate selections in one set. A named spread is one selection and introduces no written child set.
- `numberOfLines` — Count line terminators throughout the source (CRLF counts once), plus one if the last line is unterminated. Empty source has zero lines.
- `astNodeCount`, `maxAstDepth` — Number of GraphQL AST nodes, including Document and Name nodes, and longest parent-to-child path in edges. Document is at depth zero. Location metadata is excluded.
- `queryOperationCount`, `mutationOperationCount`, `subscriptionOperationCount` — Operation definitions of each kind, including shorthand queries.
- `maxOperationNameLength`, `maxFragmentNameLength` — Name lengths of named operation definitions and named fragment definitions, respectively. One observation per definition as written. Anonymous operations and fragment spread references contribute no observation. Both maxima are 0 when their population is empty.
- `anonymousOperationCount` — Operation definitions without a name.
- `namedFragmentCount`, `unusedFragmentCount` — Named fragment definitions, and the subset unreachable by spreads from any operation.
- `validationErrorCount`, `validationErrorsTruncated` — Errors reported against the matching schema, excluding an error-limit sentinel, and whether validation stopped at that limit.

## Operation statistics

A **field occurrence** is one visit to a Field in the operation with named spreads expanded at every use. Include aliases, meta-fields, conditional selections and all type branches. A **sibling group** contains the fields immediately inside one selection set after looking through fragments, stopping at child fields. A response name is the alias if present, otherwise the field name.

- `maxFieldNameLength`, `maxResponseKeyLength` — One UTF-8 byte length per expanded field occurrence. For the first use the underlying field name. For the second use the response name (alias when present, otherwise field name). For `nickname: displayName` the two lengths are 11 and 8. Compute both before merging.
- `operationKind` — Query, mutation or subscription.
- `fieldOccurrenceCount`, `writtenFieldCount` — Expanded field occurrences, and Fields as written in the operation and its distinct reachable fragment definitions, counting each definition once.
- `maxFieldDepth` — Most non-leaf fields on one expanded path. A field adds 1 exactly when it has a selection set. A leaf-only operation has depth 0.
- `maxSelectionSetDepth` — Most selection sets on one expanded path. Count the operation's root set, each field's child set, each inline fragment's set and the set entered at each named spread. Input-object braces do not count. For a complete operation this is at least `maxFieldDepth + 1`.
- `rootFieldOccurrenceCount`, `maxSiblingFieldOccurrenceCount` — Size of the root sibling group and largest sibling group, respectively.
- `aliasOccurrenceCount`, `maxAliasesPerField` — Aliased field occurrences, and most distinct explicit aliases of one field name in one sibling group.
- `maxOccurrencesPerResponsePath` — Most field occurrences with the same sequence of response names from the root.
- `reachableFragmentCount`, `fragmentSpreadCount`, `maxFragmentSpreadDepth` — Distinct named fragments reached, expanded named spread visits, and most named spreads on one path.
- `fragmentFieldOccurrenceCount` — Field occurrences reached through at least one named spread. Dividing by `fieldOccurrenceCount` gives the share supplied by named fragments.
- `maxDistinctArgumentSetsPerField` — Within one sibling group, most distinct supplied argument sets for the same underlying field. Compare argument and input-object fields by name, lists in order, variable references by name, and scalar literals by AST kind and value. Include the empty argument set.
- `fieldArgumentCount`, `directiveArgumentCount` — Supplied arguments summed over field occurrences and directive applications, respectively.
- `maxArgumentsPerField`, `maxArgumentsPerDirective` — Largest supplied argument count on a single field or directive, respectively.
- `variableArgumentCount`, `constantArgumentCount`, `mixedArgumentCount` — Supplied field and directive arguments whose value is a bare variable, contains no variables, or is a list/object containing variables, respectively.
- `variableDefinitionCount`, `variableUseCount` — Variable definitions on the operation, and variable references in expanded argument values, including nested values.
- `defaultedVariableDefinitionCount`, `unusedVariableDefinitionCount` — Operation variables with a written default (including null), and operation variables with no reference in the operation or its reachable fragments, respectively.
- `maxInputListLength`, `maxInputObjectWidth`, `maxInputValueDepth` — Over argument values and variable defaults: most immediate elements in one list, most immediate fields in one object, and most list/object containers on one value path.
- `directiveApplicationCount`, `maxDirectivesPerNode` — Total directive applications and most on one AST node. Include directives on the operation and its variable definitions once, and on selections and reached fragment definitions at each visit.
- `maxSameDirectivePerNode` — Most applications of a single directive name on one AST node.
- `inlineFragmentCount`, `deferSiteCount`, `streamSiteCount` — Expanded visits to inline fragments and to applications of `@defer` and `@stream`, respectively, irrespective of conditions.
- `conditionalDirectiveCount`, `conditionVariableCount` — Applications of `@skip` and `@include` on expanded selections, and distinct variable names in their `if` arguments. A selection bearing both contributes 2 applications, even when both refer to the same variable.
- `maxConditionalDirectiveDepth` — Most conditional directive applications on one expanded path. Include applications on fields, named spreads and inline fragments. A selection bearing both directives contributes 2.
- `maxIntrospectionFieldDepth`, `maxIntrospectionSiblingWidth` — Field depth and sibling width restricted to branches whose root field is `__type` or `__schema`, including that root field.
- `schemaIntrospectionRootCount`, `typeIntrospectionRootCount` — Root field occurrences selecting `__schema` and `__type`, respectively, regardless of alias. Compare their sum with `rootFieldOccurrenceCount` to distinguish pure, mixed and ordinary operations.
- `maxApplicationFieldDepth`, `maxApplicationSiblingWidth` — Field depth and sibling width after excluding branches rooted at `__schema` or `__type`. These isolate application limits in mixed operations.
- `maxIntrospectionOfTypeDepth` — Longest uninterrupted chain of underlying fields named `ofType` in a schema-introspection branch. Fragment boundaries preserve the chain.
- `typenameFieldCount` — Occurrences of the underlying field `__typename`, including aliased uses.

## Operation statistics requiring a schema

**List depth** counts list-returning fields. A field itself belongs to the bucket for the number of list-returning **ancestors** it has. Its children move one bucket deeper if it returns a list. For `{ teams { captain { name } players { id } } }`, with lists at `teams` and `players`, buckets 0, 1 and 2 contain 1, 3 and 1 fields respectively.

- `maxCumulativeListWrappers` — Largest sum of List wrappers in field return types along one selected path, including its leaf. One field returning `[[Int]]` contributes two.
- `maxListFieldDepth` — Most list-returning fields on one path, including the final field even if it has no selection set.
- `fieldCountByListDepth` — At each exact list depth, total field occurrences across the operation in that bucket.
- `maxSelectionSetDepthByListDepth` — At each exact list depth, greatest absolute depth of a selection set entered after crossing that many list fields. Null if none.
- `maxCoordinateRepetitions`, `maxTypeRepetitions` — Greatest repeat count beyond the first on one path for a declared parent-type/field coordinate or a named return type, respectively. Ignore aliases. For types include the root operation type as the first path entry.
- `mergedRootFieldCount`, `maxMergedSiblingWidth` — Distinct root response names and greatest sibling response-name count after recursively combining subselections of merged fields. Take the maximum over possible concrete types at each parent. Honor literal conditions and include selections with unknown variable conditions.
- `maxMergedFieldCount` — Total field groups in the recursively merged operation. Count each group once plus its child total, treating each list as one item. At an abstract parent take the greatest total for any one possible concrete type before summing sibling subtrees. Use the same directive convention as `mergedRootFieldCount`.
- `deprecatedFieldOccurrenceCount` — Expanded field occurrences whose field definition on the declared parent type is deprecated.
- `maxAbstractSelectionDepth` — Most fields on one expanded root-to-field path whose declared return type is an interface or union after removing List and Non-Null wrappers. Each such field contributes one, even if only one concrete type is possible. Fragment type conditions add no depth.
- `maxPossibleTypeCount` — Most concrete object types allowed at one visited selection set by its declared type and enclosing type conditions at that position.
- `literalPageSizeCount`, `variablePageSizeCount`, `defaultedPageSizeCount`, `missingPageSizeCount` — For each expanded field occurrence and each designated page-size argument on its schema definition, count supplied literals (including null), supplied variables, omissions with an SDL default, and omissions without one, respectively.
- `maxLiteralPageSize`, `maxPaginatedFieldDepth` — Largest supplied integer literal among designated page-size arguments (null if none), and most fields declaring such an argument on one path.

## Schema statistics

Count definitions after applying extensions. Exclude introspection types and implicit meta-fields. Include specified scalars declared or referenced by the application schema. Count each field on its declaring type.

- `objectTypeCount`, `interfaceTypeCount`, `unionTypeCount`, `enumTypeCount`, `scalarTypeCount`, `inputObjectTypeCount` — Named types of the corresponding kind.
- `namedTypeCount` — Sum of the six type counts above.
- `outputFieldCount`, `inputFieldCount`, `fieldArgumentDefinitionCount` — Fields on objects and interfaces, fields on input objects, and arguments defined on output fields, respectively.
- `queryRootFieldCount`, `mutationRootFieldCount`, `subscriptionRootFieldCount` — Field definitions on each operation root. Zero for an absent root.
- `customDirectiveCount` — Directive definitions other than the specified directives of the GraphQL edition used.
- `maxOutputFieldsPerType`, `maxArgumentDefinitionsPerField` — Most output fields on one object or interface, and most argument definitions on one output field.
- `listReturningFieldCount`, `maxInputFieldsPerType`, `maxValuesPerEnum` — Output fields returning a List after removing an outer Non-Null, most field definitions on one input object, and most declared values on one enum, respectively.
- `maxUnionMemberCount`, `maxInterfacePossibleTypeCount` — Most members of one union, and most concrete object types implementing one interface (including indirect implementations).
- `maxReturnTypeListDepth` — Most List wrappers on one output field’s declared return type, ignoring Non-Null. `[[Int!]!]!` contributes 2 here and one list-returning field to an operation path.
