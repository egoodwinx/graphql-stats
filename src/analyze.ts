import {
  parse,
  print,
  validate,
  visit,
  Kind,
  getNamedType,
  getNullableType,
  isListType,
  isCompositeType,
  isAbstractType,
  isObjectType,
  isInterfaceType,
  SchemaMetaFieldDef,
  TypeMetaFieldDef,
  TypeNameMetaFieldDef,
  type ArgumentNode,
  type DocumentNode,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type FragmentSpreadNode,
  type GraphQLCompositeType,
  type GraphQLField,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from "graphql";
import { operationShape, writtenShape, argumentsKey, measureValue } from "./shape.ts";
import { listWrappers } from "./schemaStats.ts";
import { mergedShape } from "./merged.ts";
import { lexicalStats, type LexicalStats } from "./lexical.ts";

/** Stats for one operation, measured with every fragment spread expanded in place
 *  for occurrence counts, with a separate concrete-type walk for merged metrics. */
export interface OperationStats {
  shape: ReturnType<typeof operationShape>;
  conditionalDirectiveCount: number;
  conditionVariableCount: number;
  maxConditionalDirectiveDepth: number;
  maxMergedFieldCount: number | null;
  mergedMeasurementComplete: boolean;
  fieldCountByListDepth: number[] | null;
  maxSelectionSetDepthByListDepth: (number | null)[] | null;
  name: string | null;
  type: "query" | "mutation" | "subscription";
  /** Distinct response keys at the root, after merging fragments. For mutations each one runs serially. */
  rootFields: number;

  // ---- depth ----
  /** Number of fields with a child selection set on the deepest expanded path. */
  maxFieldDepth: number;
  /** Nesting of selection sets, counting inline fragments and fragment spreads as levels too. */
  maxSelectionSetDepth: number;
  /** Most list-returning fields on one root-to-leaf path. */
  maxListFieldDepth: number | null;
  maxAbstractSelectionDepth: number | null;
  /** Most times one type re-appears on a single path, e.g. user{friends{friends}} = 2. 0 = no recursion. */
  maxSelfReferentialDepth: number | null;

  // ---- breadth ----
  /** Most distinct response keys in one selection set after merging fragment spreads and inline fragments. */
  maxFieldsPerSelectionSet: number;
  /** Most selections written directly in one selection set (fields + spreads + inline fragments, unmerged). */
  maxSelectionsPerSelectionSet: number;
  /** Most distinct aliases the same field is requested under in one (merged) selection set. */
  maxAliasesPerField: number;

  // ---- totals (expanded) ----
  totalFields: number;
  totalAliases: number;
  totalFragmentSpreads: number;
  totalInlineFragments: number;
  /** Variable definitions on the operation. */
  totalVariables: number;
  /** Distinct fragment definitions this operation uses (directly or transitively). */
  totalFragments: number;
  totalDirectiveUsages: number;
  totalSkipIncludeUsages: number;
  /** Distinct @skip/@include signatures, e.g. @skip(if: $a), @include(if: true). */
  uniqueSkipIncludeUsages: number;
  /** Arguments given a literal value instead of a variable (hard-coded values in persisted docs). */
  literalArguments: number;

  // ---- introspection ----
  typeIntrospectionFields: number; // __type
  schemaIntrospectionFields: number; // __schema
  typenameFields: number; // __typename

  // ---- schema-only ----
  deprecatedFieldUsages: number | null;
  /** Fields not found on their parent type (validation will also flag these). */
  unknownFields: number | null;

  /** True if expansion hit the safety budget (fragment "bombs"); expanded totals are then lower bounds. */
  expansionTruncated: boolean;
}

export interface DocumentStats {
  writtenShape: ReturnType<typeof writtenShape> | null;
  documentByteLength: number;
  validationErrorsTruncated: boolean | null;
  lexical: LexicalStats | null;
  parseError: string | null;
  operations: number;
  queries: number;
  mutations: number;
  subscriptions: number;
  anonymousOperations: number;
  fragmentDefinitions: number;
  unusedFragments: number;
  /** Directives as written in the document (not expanded). */
  directiveUsagesWritten: number;
  /** null when no schema was given. */
  validationErrors: number | null;
  validationMessages: string[];
  ops: OperationStats[];
}

export interface AnalyzeOptions {
  omitSensitive?: boolean;
  schema?: GraphQLSchema;
  /** Max nodes visited per operation while expanding fragments. */
  expansionBudget?: number;
}

export function analyzeDocument(body: string, opts: AnalyzeOptions = {}): DocumentStats {
  const out: DocumentStats = {
    writtenShape: null,
    documentByteLength: Buffer.byteLength(body, "utf8"),
    validationErrorsTruncated: null,
    lexical: null,
    parseError: null,
    operations: 0,
    queries: 0,
    mutations: 0,
    subscriptions: 0,
    anonymousOperations: 0,
    fragmentDefinitions: 0,
    unusedFragments: 0,
    directiveUsagesWritten: 0,
    validationErrors: null,
    validationMessages: [],
    ops: [],
  };

  let doc: DocumentNode;
  try {
    out.lexical = lexicalStats(body);
    doc = parse(body);
  } catch (e) {
    out.parseError = (e as Error).message;
    return out;
  }

  out.writtenShape = writtenShape(doc);
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const d of doc.definitions) {
    if (d.kind === Kind.FRAGMENT_DEFINITION) fragments.set(d.name.value, d);
  }
  visit(doc, { Directive: () => void out.directiveUsagesWritten++ });

  if (opts.schema) {
    try {
      const errors = validate(opts.schema, doc);
      out.validationErrorsTruncated = errors.at(-1)?.message === "Too many validation errors, error limit reached. Validation aborted.";
      out.validationErrors = errors.length - Number(out.validationErrorsTruncated);
      out.validationMessages = errors.slice(0, 5).map((e) => e.message);
    } catch (error) {
      out.validationMessages = [(error as Error).message];
    }
  }

  for (const d of doc.definitions) {
    if (d.kind !== Kind.OPERATION_DEFINITION) continue;
    out.operations++;
    if (d.operation === "query") out.queries++;
    else if (d.operation === "mutation") out.mutations++;
    else out.subscriptions++;
    if (!d.name) out.anonymousOperations++;
    out.ops.push(analyzeOperation(d, fragments, opts, out.validationErrors === 0));
  }
  // Reachability is a property of the written graph, independent of expansion limits.
  const pending: string[] = [];
  const reached = new Set<string>();
  const enqueue = { FragmentSpread(node: FragmentSpreadNode) { pending.push(node.name.value); } };
  for (const definition of doc.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION) visit(definition, enqueue);
  }
  while (pending.length) {
    const name = pending.pop()!;
    const fragment = fragments.get(name);
    if (fragment && !reached.has(name)) {
      reached.add(name);
      visit(fragment, enqueue);
    }
  }
  out.fragmentDefinitions = doc.definitions.filter(d => d.kind === Kind.FRAGMENT_DEFINITION).length;
  out.unusedFragments = doc.definitions.filter(d => d.kind === Kind.FRAGMENT_DEFINITION && !reached.has(d.name.value)).length;
  return out;
}

function analyzeOperation(
  op: OperationDefinitionNode,
  fragments: Map<string, FragmentDefinitionNode>,
  { schema, expansionBudget = 1_000_000, omitSensitive }: AnalyzeOptions,
  valid: boolean,
): OperationStats {
  const shape = operationShape(!!schema);
  const s: OperationStats = {
    shape,
    conditionalDirectiveCount: 0,
    conditionVariableCount: 0,
    maxConditionalDirectiveDepth: 0,
    fieldCountByListDepth: schema ? [] : null,
    maxSelectionSetDepthByListDepth: schema ? [] : null,
    maxMergedFieldCount: null,
    mergedMeasurementComplete: false,
    name: op.name?.value ?? null,
    type: op.operation as OperationStats["type"],
    rootFields: 0,
    maxFieldDepth: 0,
    maxSelectionSetDepth: 0,
    maxListFieldDepth: schema ? 0 : null,
    maxAbstractSelectionDepth: schema ? 0 : null,
    maxSelfReferentialDepth: schema ? 0 : null,
    maxFieldsPerSelectionSet: 0,
    maxSelectionsPerSelectionSet: 0,
    maxAliasesPerField: 0,
    totalFields: 0,
    totalAliases: 0,
    totalFragmentSpreads: 0,
    totalInlineFragments: 0,
    totalVariables: op.variableDefinitions?.length ?? 0,
    totalFragments: 0,
    totalDirectiveUsages: 0,
    totalSkipIncludeUsages: 0,
    uniqueSkipIncludeUsages: 0,
    literalArguments: 0,
    typeIntrospectionFields: 0,
    schemaIntrospectionFields: 0,
    typenameFields: 0,
    deprecatedFieldUsages: schema ? 0 : null,
    unknownFields: schema ? 0 : null,
    expansionTruncated: false,
  };

  const conditionVariables = new Set<string>();
  const usedVariables = new Set<string>();
  const writtenFields = new Set<FieldNode>();
  const coordinateCounts = new Map<string, number>();
  const pathCounts = new Map<string, number>();
  const used = new Set<string>();
  const skipIncludeSignatures = new Set<string>();
  const typeCountsOnPath = new Map<string, number>(); // composite type -> occurrences on current path
  let budget = expansionBudget;

  const countArguments = (args: readonly ArgumentNode[] | undefined) => {
    for (const a of args ?? []) {
      const usesVariable = measureValue(a.value, shape, usedVariables);
      if (a.value.kind === Kind.VARIABLE) shape.variableArgumentCount++;
      else if (usesVariable) shape.mixedArgumentCount++;
      else shape.constantArgumentCount++;
    }
  };
  const countDirectives = (dirs: readonly DirectiveNode[] | undefined) => {
    shape.maxDirectivesPerNode = Math.max(shape.maxDirectivesPerNode, dirs?.length ?? 0);
    const byName = new Map<string, number>();
    for (const d of dirs ?? []) {
      const n = (byName.get(d.name.value) ?? 0) + 1;
      byName.set(d.name.value, n);
      shape.maxSameDirectivePerNode = Math.max(shape.maxSameDirectivePerNode, n);
      if (d.name.value === "defer") shape.deferSiteCount++;
      if (d.name.value === "stream") shape.streamSiteCount++;
      shape.directiveArgumentCount += d.arguments?.length ?? 0;
      shape.maxArgumentsPerDirective = Math.max(shape.maxArgumentsPerDirective, d.arguments?.length ?? 0);
      countArguments(d.arguments);
      s.totalDirectiveUsages++;
      const name = d.name.value;
      if (name === "skip" || name === "include") {
        s.totalSkipIncludeUsages++;
        const ifArg = d.arguments?.find((a) => a.name.value === "if");
        skipIncludeSignatures.add(`@${name}(if: ${ifArg ? print(ifArg.value) : "?"})`);
      }
    }
  };

  const rootType = schema
    ? (schema.getRootType(op.operation) ?? undefined)
    : undefined;

  interface Ctx {
    path: string;
    intro: boolean;
    ofType: number;
    wrappers: number;
    paginated: number;
    possible: ReadonlySet<string> | undefined;
    conditionalDepth: number;
    fieldDepth: number;
    setDepth: number;
    listDepth: number;
    abstractDepth: number;
    fragStack: ReadonlySet<string>;
  }

  function possibleTypes(t?: GraphQLCompositeType, within?: ReadonlySet<string>) {
    if (!schema || !t) return undefined;
    const types = isObjectType(t) ? [t] : schema.getPossibleTypes(t);
    return new Set(types.map(type => type.name).filter(name => !within || within.has(name)));
  }

  /** Walks one selection set. Fields (including those reached through fragments) are pushed
   *  into `merged`, which represents the owning field's selection set after fragment merging. */
  const walkSet = (
    set: SelectionSetNode,
    parentType: GraphQLCompositeType | undefined,
    ctx: Ctx,
    merged: FieldNode[],
  ) => {
    if (budget <= 0) {
      s.expansionTruncated = true;
      return;
    }
    if (schema) shape.maxPossibleTypeCount = Math.max(shape.maxPossibleTypeCount!, ctx.possible?.size ?? 0);
    const setDepth = ctx.setDepth + 1;
    s.maxSelectionSetDepth = Math.max(s.maxSelectionSetDepth, setDepth);
    s.maxSelectionsPerSelectionSet = Math.max(s.maxSelectionsPerSelectionSet, set.selections.length);

    if (s.maxSelectionSetDepthByListDepth) {
      const depths = s.maxSelectionSetDepthByListDepth;
      depths[ctx.listDepth] = Math.max(depths[ctx.listDepth] ?? 0, setDepth);
    }
    for (const sel of set.selections) {
      if (--budget < 0) {
        s.expansionTruncated = true;
        break;
      }
      let conditionalDepth = ctx.conditionalDepth;
      for (const directive of sel.directives ?? []) {
        if (directive.name.value !== "include" && directive.name.value !== "skip") continue;
        conditionalDepth++;
        s.conditionalDirectiveCount++;
        const value = directive.arguments?.find(a => a.name.value === "if")?.value;
        if (value?.kind === Kind.VARIABLE) conditionVariables.add(value.name.value);
      }
      s.maxConditionalDirectiveDepth = Math.max(s.maxConditionalDirectiveDepth, conditionalDepth);
      countDirectives(sel.directives);
      if (sel.kind === Kind.FIELD) {
        merged.push(sel);
        walkField(sel, parentType, { ...ctx, conditionalDepth, setDepth });
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        s.totalInlineFragments++;
        const t = sel.typeCondition ? compositeType(schema, sel.typeCondition.name.value) : parentType;
        walkSet(sel.selectionSet, t, { ...ctx, conditionalDepth, setDepth, possible: possibleTypes(t, ctx.possible) }, merged);
      } else {
        s.totalFragmentSpreads++;
        const name = sel.name.value;
        const frag = fragments.get(name);
        if (!frag || ctx.fragStack.has(name)) {
          s.expansionTruncated = true;
          continue;
        }
        used.add(name);
        shape.maxFragmentSpreadDepth = Math.max(shape.maxFragmentSpreadDepth, ctx.fragStack.size + 1);
        countDirectives(frag.directives);
        const t = compositeType(schema, frag.typeCondition.name.value);
        walkSet(frag.selectionSet, t, { ...ctx, conditionalDepth, setDepth, possible: possibleTypes(t, ctx.possible), fragStack: new Set(ctx.fragStack).add(name) }, merged);
      }
    }
  };

  const walkField = (field: FieldNode, parentType: GraphQLCompositeType | undefined, ctx: Ctx) => {
    s.totalFields++;
    writtenFields.add(field);
    if (ctx.fragStack.size) shape.fragmentFieldOccurrenceCount++;
    if (field.alias) s.totalAliases++;
    const name = field.name.value;
    if (name === "__typename") s.typenameFields++;
    else if (name === "__type") s.typeIntrospectionFields++;
    else if (name === "__schema") s.schemaIntrospectionFields++;
    for (const arg of field.arguments ?? []) if (arg.value.kind !== Kind.VARIABLE) s.literalArguments++;

    const fieldDepth = ctx.fieldDepth + Number(!!field.selectionSet);
    if (s.fieldCountByListDepth) {
      const counts = s.fieldCountByListDepth;
      counts[ctx.listDepth] = (counts[ctx.listDepth] ?? 0) + 1;
    }
    const key = field.alias?.value ?? name;
    const path = ctx.path + "/" + key;
    const occurrences = (pathCounts.get(path) ?? 0) + 1;
    pathCounts.set(path, occurrences);
    shape.maxOccurrencesPerResponsePath = Math.max(shape.maxOccurrencesPerResponsePath, occurrences);
    shape.maxFieldNameLength = Math.max(shape.maxFieldNameLength, name.length);
    shape.maxResponseKeyLength = Math.max(shape.maxResponseKeyLength, key.length);
    const intro = ctx.path ? ctx.intro : name === "__type" || name === "__schema";
    if (!ctx.path && name === "__type") shape.typeIntrospectionRootCount++;
    if (!ctx.path && name === "__schema") shape.schemaIntrospectionRootCount++;
    if (intro) shape.maxIntrospectionFieldDepth = Math.max(shape.maxIntrospectionFieldDepth, fieldDepth);
    else shape.maxApplicationFieldDepth = Math.max(shape.maxApplicationFieldDepth, fieldDepth);
    const ofType = intro && name === "ofType" ? ctx.ofType + 1 : 0;
    shape.maxIntrospectionOfTypeDepth = Math.max(shape.maxIntrospectionOfTypeDepth, ofType);
    shape.fieldArgumentCount += field.arguments?.length ?? 0;
    shape.maxArgumentsPerField = Math.max(shape.maxArgumentsPerField, field.arguments?.length ?? 0);
    countArguments(field.arguments);
    s.maxFieldDepth = Math.max(s.maxFieldDepth, fieldDepth);

    let wrappers = ctx.wrappers;
    let paginated = ctx.paginated;
    let coordinate: string | undefined;
    let listDepth = ctx.listDepth;
    let abstractDepth = ctx.abstractDepth;
    let childType: GraphQLCompositeType | undefined;
    let countedType: string | undefined;

    if (schema) {
      const def = parentType ? fieldDef(schema, parentType, name) : undefined;
      if (!def) {
        if (parentType) s.unknownFields!++;
      } else {
        coordinate = parentType!.name + "." + name;
        const repeats = coordinateCounts.get(coordinate) ?? 0;
        coordinateCounts.set(coordinate, repeats + 1);
        shape.maxCoordinateRepetitions = Math.max(shape.maxCoordinateRepetitions!, repeats);
        wrappers += listWrappers(def.type);
        shape.maxCumulativeListWrappers = Math.max(shape.maxCumulativeListWrappers!, wrappers);
        const pageArgs = def.args.filter(a => (a.name === "first" || a.name === "last") && getNamedType(a.type).name === "Int" && !isListType(getNullableType(a.type)));
        if (pageArgs.length) paginated++;
        shape.maxPaginatedFieldDepth = Math.max(shape.maxPaginatedFieldDepth!, paginated);
        for (const arg of pageArgs) {
          const val = field.arguments?.find(a => a.name.value === arg.name)?.value;
          if (!val && arg.defaultValue === undefined) shape.missingPageSizeCount!++;
          else if (!val) shape.defaultedPageSizeCount!++;
          else if (val.kind === Kind.VARIABLE) shape.variablePageSizeCount!++;
          else {
            shape.literalPageSizeCount!++;
            if (!omitSensitive && val.kind === Kind.INT) shape.maxLiteralPageSize = Math.max(shape.maxLiteralPageSize ?? -Infinity, Number(val.value));
          }
        }
        if (def.deprecationReason != null) s.deprecatedFieldUsages!++;
        if (isListType(getNullableType(def.type))) listDepth++;
        const named = getNamedType(def.type);
        if (isAbstractType(named)) {
          abstractDepth++;
          s.maxAbstractSelectionDepth = Math.max(s.maxAbstractSelectionDepth!, abstractDepth);
        }
        if (isCompositeType(named)) {
          childType = named;
          const n = (typeCountsOnPath.get(named.name) ?? 0) + 1;
          typeCountsOnPath.set(named.name, n);
          countedType = named.name;
          s.maxSelfReferentialDepth = Math.max(s.maxSelfReferentialDepth!, n - 1);
        }
      }
      s.maxListFieldDepth = Math.max(s.maxListFieldDepth!, listDepth);
    }

    if (field.selectionSet) {
      const merged: FieldNode[] = [];
      walkSet(field.selectionSet, childType, { ...ctx, path, intro, ofType, wrappers, paginated, fieldDepth, listDepth, abstractDepth, possible: possibleTypes(childType) }, merged);
      measureMergedSet(merged, intro);
    }
    if (coordinate) coordinateCounts.set(coordinate, coordinateCounts.get(coordinate)! - 1);
    if (countedType) typeCountsOnPath.set(countedType, typeCountsOnPath.get(countedType)! - 1);
  };

  const measureMergedSet = (fields: FieldNode[], intro?: boolean): number => {
    shape.maxSiblingFieldOccurrenceCount = Math.max(shape.maxSiblingFieldOccurrenceCount, fields.length);
    const introWidth = intro === undefined ? fields.filter(f => ["__schema", "__type"].includes(f.name.value)).length : intro ? fields.length : 0;
    shape.maxIntrospectionSiblingWidth = Math.max(shape.maxIntrospectionSiblingWidth, introWidth);
    shape.maxApplicationSiblingWidth = Math.max(shape.maxApplicationSiblingWidth, fields.length - introWidth);
    const argSets = new Map<string, Set<string>>();
    const keys = new Set<string>();
    const aliasesByField = new Map<string, Set<string>>();
    for (const f of fields) {
      const signatures = argSets.get(f.name.value) ?? new Set<string>();
      signatures.add(argumentsKey(f.arguments));
      argSets.set(f.name.value, signatures);
      shape.maxDistinctArgumentSetsPerField = Math.max(shape.maxDistinctArgumentSetsPerField, signatures.size);
      keys.add(f.alias?.value ?? f.name.value);
      if (f.alias) {
        const set = aliasesByField.get(f.name.value) ?? new Set<string>();
        set.add(f.alias.value);
        aliasesByField.set(f.name.value, set);
      }
    }
    s.maxFieldsPerSelectionSet = Math.max(s.maxFieldsPerSelectionSet, keys.size);
    for (const a of aliasesByField.values()) s.maxAliasesPerField = Math.max(s.maxAliasesPerField, a.size);
    return keys.size;
  };

  countDirectives(op.directives);
  for (const v of op.variableDefinitions ?? []) {
    countDirectives(v.directives);
    if (v.defaultValue) {
      shape.defaultedVariableDefinitionCount++;
      measureValue(v.defaultValue, shape, usedVariables);
    }
  }
  if (rootType) typeCountsOnPath.set(rootType.name, 1);

  const rootMerged: FieldNode[] = [];
  walkSet(op.selectionSet, rootType, { path: "", intro: false, ofType: 0, wrappers: 0, paginated: 0, possible: possibleTypes(rootType), conditionalDepth: 0, fieldDepth: 0, setDepth: 0, listDepth: 0, abstractDepth: 0, fragStack: new Set() }, rootMerged);
  shape.rootFieldOccurrenceCount = rootMerged.length;
  shape.writtenFieldCount = writtenFields.size;
  shape.unusedVariableDefinitionCount = op.variableDefinitions?.filter(v => !usedVariables.has(v.variable.name.value)).length ?? 0;
  s.rootFields = measureMergedSet(rootMerged);
  if (schema && rootType && valid) {
    const merged = mergedShape(schema, rootType, op.selectionSet, fragments, expansionBudget);
    s.rootFields = merged.rootCount;
    s.maxFieldsPerSelectionSet = merged.widest;
    s.maxMergedFieldCount = merged.total;
    s.mergedMeasurementComplete = merged.complete;
  }
  if (s.maxListFieldDepth !== null) {
    for (let depth = 0; depth <= s.maxListFieldDepth; depth++) {
      s.fieldCountByListDepth![depth] ??= 0;
      s.maxSelectionSetDepthByListDepth![depth] ??= null;
    }
  }
  s.conditionVariableCount = conditionVariables.size;
  s.totalFragments = used.size;
  s.uniqueSkipIncludeUsages = skipIncludeSignatures.size;
  return s;
}

function compositeType(schema: GraphQLSchema | undefined, name: string): GraphQLCompositeType | undefined {
  const t = schema?.getType(name);
  return t && isCompositeType(t) ? t : undefined;
}

function fieldDef(
  schema: GraphQLSchema,
  parent: GraphQLCompositeType,
  name: string,
): GraphQLField<unknown, unknown> | undefined {
  if (name === "__typename") return TypeNameMetaFieldDef;
  if (parent === schema.getQueryType()) {
    if (name === "__schema") return SchemaMetaFieldDef;
    if (name === "__type") return TypeMetaFieldDef;
  }
  if (isObjectType(parent) || isInterfaceType(parent)) return parent.getFields()[name];
  return undefined;
}
