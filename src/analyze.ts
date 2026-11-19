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
  isObjectType,
  isInterfaceType,
  SchemaMetaFieldDef,
  TypeMetaFieldDef,
  TypeNameMetaFieldDef,
  type DocumentNode,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLCompositeType,
  type GraphQLField,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from "graphql";
import { lexicalStats, type LexicalStats } from "./lexical.js";

/** Stats for one operation, measured with every fragment spread expanded in place
 *  (i.e. what the server actually executes). `null` = needs a schema that wasn't given. */
export interface OperationStats {
  name: string | null;
  type: "query" | "mutation" | "subscription";
  /** Distinct response keys at the root, after merging fragments. For mutations each one runs serially. */
  rootFields: number;

  // ---- depth ----
  /** Fields from root to deepest leaf (root field = 1). `__typename` doesn't add depth. */
  maxFieldDepth: number;
  /** Nesting of selection sets, counting inline fragments and fragment spreads as levels too. */
  maxSelectionSetDepth: number;
  /** Most list-returning fields on one root-to-leaf path. */
  maxListFieldDepth: number | null;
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
  schema?: GraphQLSchema;
  /** Max nodes visited per operation while expanding fragments. */
  expansionBudget?: number;
}

export function analyzeDocument(body: string, opts: AnalyzeOptions = {}): DocumentStats {
  const out: DocumentStats = {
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

  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const d of doc.definitions) {
    if (d.kind === Kind.FRAGMENT_DEFINITION) fragments.set(d.name.value, d);
  }
  out.fragmentDefinitions = fragments.size;
  visit(doc, { Directive: () => void out.directiveUsagesWritten++ });

  if (opts.schema) {
    const errors = validate(opts.schema, doc);
    out.validationErrors = errors.length;
    out.validationMessages = errors.slice(0, 5).map((e) => e.message);
  }

  const usedAnywhere = new Set<string>();
  for (const d of doc.definitions) {
    if (d.kind !== Kind.OPERATION_DEFINITION) continue;
    out.operations++;
    if (d.operation === "query") out.queries++;
    else if (d.operation === "mutation") out.mutations++;
    else out.subscriptions++;
    if (!d.name) out.anonymousOperations++;
    const { stats, used } = analyzeOperation(d, fragments, opts);
    out.ops.push(stats);
    used.forEach((f) => usedAnywhere.add(f));
  }
  out.unusedFragments = [...fragments.keys()].filter((f) => !usedAnywhere.has(f)).length;
  return out;
}

function analyzeOperation(
  op: OperationDefinitionNode,
  fragments: Map<string, FragmentDefinitionNode>,
  { schema, expansionBudget = 1_000_000 }: AnalyzeOptions,
): { stats: OperationStats; used: Set<string> } {
  const s: OperationStats = {
    name: op.name?.value ?? null,
    type: op.operation as OperationStats["type"],
    rootFields: 0,
    maxFieldDepth: 0,
    maxSelectionSetDepth: 0,
    maxListFieldDepth: schema ? 0 : null,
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

  const used = new Set<string>();
  const skipIncludeSignatures = new Set<string>();
  const typeCountsOnPath = new Map<string, number>(); // composite type -> occurrences on current path
  let budget = expansionBudget;

  const countDirectives = (dirs: readonly DirectiveNode[] | undefined) => {
    for (const d of dirs ?? []) {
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
    fieldDepth: number;
    setDepth: number;
    listDepth: number;
    fragStack: ReadonlySet<string>;
  }

  /** Walks one selection set. Fields (including those reached through fragments) are pushed
   *  into `merged`, which represents the owning field's selection set after fragment merging. */
  const walkSet = (
    set: SelectionSetNode,
    parentType: GraphQLCompositeType | undefined,
    ctx: Ctx,
    merged: FieldNode[],
  ) => {
    if (--budget < 0) {
      s.expansionTruncated = true;
      return;
    }
    const setDepth = ctx.setDepth + 1;
    s.maxSelectionSetDepth = Math.max(s.maxSelectionSetDepth, setDepth);
    s.maxSelectionsPerSelectionSet = Math.max(s.maxSelectionsPerSelectionSet, set.selections.length);

    for (const sel of set.selections) {
      countDirectives(sel.directives);
      if (sel.kind === Kind.FIELD) {
        merged.push(sel);
        walkField(sel, parentType, { ...ctx, setDepth });
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        s.totalInlineFragments++;
        const t = sel.typeCondition ? compositeType(schema, sel.typeCondition.name.value) : parentType;
        walkSet(sel.selectionSet, t, { ...ctx, setDepth }, merged);
      } else {
        s.totalFragmentSpreads++;
        const name = sel.name.value;
        const frag = fragments.get(name);
        if (!frag || ctx.fragStack.has(name)) continue; // unknown or cyclic (invalid) — don't loop
        used.add(name);
        countDirectives(frag.directives);
        const t = compositeType(schema, frag.typeCondition.name.value);
        walkSet(frag.selectionSet, t, { ...ctx, setDepth, fragStack: new Set(ctx.fragStack).add(name) }, merged);
      }
    }
  };

  const walkField = (field: FieldNode, parentType: GraphQLCompositeType | undefined, ctx: Ctx) => {
    s.totalFields++;
    if (field.alias) s.totalAliases++;
    const name = field.name.value;
    if (name === "__typename") s.typenameFields++;
    else if (name === "__type") s.typeIntrospectionFields++;
    else if (name === "__schema") s.schemaIntrospectionFields++;
    for (const arg of field.arguments ?? []) if (arg.value.kind !== Kind.VARIABLE) s.literalArguments++;

    const fieldDepth = name === "__typename" ? ctx.fieldDepth : ctx.fieldDepth + 1;
    s.maxFieldDepth = Math.max(s.maxFieldDepth, fieldDepth);

    let listDepth = ctx.listDepth;
    let childType: GraphQLCompositeType | undefined;
    let countedType: string | undefined;

    if (schema) {
      const def = parentType ? fieldDef(schema, parentType, name) : undefined;
      if (!def) {
        if (parentType) s.unknownFields!++;
      } else {
        if (def.deprecationReason != null) s.deprecatedFieldUsages!++;
        if (isListType(getNullableType(def.type))) listDepth++;
        const named = getNamedType(def.type);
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
      walkSet(field.selectionSet, childType, { ...ctx, fieldDepth, listDepth }, merged);
      measureMergedSet(merged);
    }
    if (countedType) typeCountsOnPath.set(countedType, typeCountsOnPath.get(countedType)! - 1);
  };

  const measureMergedSet = (fields: FieldNode[]): number => {
    const keys = new Set<string>();
    const aliasesByField = new Map<string, Set<string>>();
    for (const f of fields) {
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
  for (const v of op.variableDefinitions ?? []) countDirectives(v.directives);
  if (rootType) typeCountsOnPath.set(rootType.name, 1);

  const rootMerged: FieldNode[] = [];
  walkSet(op.selectionSet, rootType, { fieldDepth: 0, setDepth: 0, listDepth: 0, fragStack: new Set() }, rootMerged);
  s.rootFields = measureMergedSet(rootMerged);
  s.totalFragments = used.size;
  s.uniqueSkipIncludeUsages = skipIncludeSignatures.size;
  return { stats: s, used };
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
