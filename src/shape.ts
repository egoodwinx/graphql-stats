import { Kind, visit, type ArgumentNode, type DocumentNode, type ValueNode } from "graphql";

export function writtenShape(doc: DocumentNode) {
  const result = {
    astNodeCount: 0, maxAstDepth: 0, writtenSpreadCount: 0,
    maxWrittenSelectionSetWidth: 0, maxWrittenSelectionSetDepth: 0,
    maxOperationNameLength: 0, maxFragmentNameLength: 0,
  };
  let astDepth = 0;
  let setDepth = 0;
  visit(doc, {
    enter(node) {
      result.astNodeCount++;
      result.maxAstDepth = Math.max(result.maxAstDepth, astDepth++);
      if (node.kind === Kind.SELECTION_SET) {
        result.maxWrittenSelectionSetDepth = Math.max(result.maxWrittenSelectionSetDepth, ++setDepth);
        result.maxWrittenSelectionSetWidth = Math.max(result.maxWrittenSelectionSetWidth, node.selections.length);
      } else if (node.kind === Kind.FRAGMENT_SPREAD) result.writtenSpreadCount++;
      else if (node.kind === Kind.OPERATION_DEFINITION) result.maxOperationNameLength = Math.max(result.maxOperationNameLength, node.name?.value.length ?? 0);
      else if (node.kind === Kind.FRAGMENT_DEFINITION) result.maxFragmentNameLength = Math.max(result.maxFragmentNameLength, node.name.value.length);
    },
    leave(node) {
      astDepth--;
      if (node.kind === Kind.SELECTION_SET) setDepth--;
    },
  });
  return result;
}

export function operationShape(hasSchema: boolean) {
  const typed = hasSchema ? 0 : null;
  return {
    maxFieldNameLength: 0, maxResponseKeyLength: 0, writtenFieldCount: 0,
    rootFieldOccurrenceCount: 0, maxSiblingFieldOccurrenceCount: 0, maxOccurrencesPerResponsePath: 0,
    maxFragmentSpreadDepth: 0, fragmentFieldOccurrenceCount: 0, maxDistinctArgumentSetsPerField: 0,
    fieldArgumentCount: 0, directiveArgumentCount: 0, maxArgumentsPerField: 0, maxArgumentsPerDirective: 0,
    variableArgumentCount: 0, constantArgumentCount: 0, mixedArgumentCount: 0,
    variableUseCount: 0, defaultedVariableDefinitionCount: 0, unusedVariableDefinitionCount: 0,
    maxInputListLength: 0, maxInputObjectWidth: 0, maxInputValueDepth: 0,
    maxDirectivesPerNode: 0, maxSameDirectivePerNode: 0, deferSiteCount: 0, streamSiteCount: 0,
    maxIntrospectionFieldDepth: 0, maxIntrospectionSiblingWidth: 0, maxApplicationFieldDepth: 0,
    maxApplicationSiblingWidth: 0, maxIntrospectionOfTypeDepth: 0,
    schemaIntrospectionRootCount: 0, typeIntrospectionRootCount: 0,
    maxCumulativeListWrappers: typed, maxCoordinateRepetitions: typed, maxPossibleTypeCount: typed,
    literalPageSizeCount: typed, variablePageSizeCount: typed, defaultedPageSizeCount: typed, missingPageSizeCount: typed,
    maxLiteralPageSize: null as number | null, maxPaginatedFieldDepth: typed,
  };
}

export function measureValue(value: ValueNode, stats: ReturnType<typeof operationShape>, variables: Set<string>, depth = 0): boolean {
  if (value.kind === Kind.VARIABLE) {
    stats.variableUseCount++;
    variables.add(value.name.value);
    return true;
  }
  if (value.kind !== Kind.LIST && value.kind !== Kind.OBJECT) return false;
  stats.maxInputValueDepth = Math.max(stats.maxInputValueDepth, depth + 1);
  let mixed = false;
  if (value.kind === Kind.LIST) {
    stats.maxInputListLength = Math.max(stats.maxInputListLength, value.values.length);
    for (const item of value.values) if (measureValue(item, stats, variables, depth + 1)) mixed = true;
  } else {
    stats.maxInputObjectWidth = Math.max(stats.maxInputObjectWidth, value.fields.length);
    for (const f of value.fields) if (measureValue(f.value, stats, variables, depth + 1)) mixed = true;
  }
  return mixed;
}

function valueKey(value: ValueNode): unknown {
  switch (value.kind) {
    case Kind.VARIABLE: return [value.kind, value.name.value];
    case Kind.LIST: return [value.kind, value.values.map(valueKey)];
    case Kind.OBJECT: return [value.kind, sortedEntries(value.fields)];
    case Kind.NULL: return [value.kind];
    default: return [value.kind, value.value];
  }
}

function sortedEntries(nodes: readonly { name: {value: string}; value: ValueNode }[]) {
  return nodes.map(n => [n.name.value, valueKey(n.value)] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

export function argumentsKey(args: readonly ArgumentNode[] = []) {
  return JSON.stringify(sortedEntries(args));
}
