import {
  getNamedType, isAbstractType, isCompositeType, isObjectType, Kind,
  SchemaMetaFieldDef, TypeMetaFieldDef,
  type FieldNode, type FragmentDefinitionNode, type GraphQLCompositeType,
  type GraphQLObjectType, type GraphQLSchema, type SelectionSetNode,
} from "graphql";

/** Count response keys on feasible concrete types. Variables can enable either branch. */
export function mergedShape(schema: GraphQLSchema, root: GraphQLObjectType, selectionSet: SelectionSetNode,
  fragments: Map<string, FragmentDefinitionNode>, budget: number) {
  let widest = 0;
  let rootCount = 0;
  let complete = true;

  function measure(parent: GraphQLCompositeType, sets: Set<SelectionSetNode>, atRoot: boolean): number {
    let greatestTotal = 0;
    for (const concrete of isObjectType(parent) ? [parent] : schema.getPossibleTypes(parent)) {
      if (!complete) break;
      const groups = new Map<string, FieldNode[]>();
      const visited = new Set<SelectionSetNode>();
      function collect(set: SelectionSetNode) {
        if (visited.has(set)) return;
        visited.add(set);
        for (const selection of set.selections) {
          if (--budget < 0) { complete = false; return; }
          if (selection.directives?.some(d => {
            const value = d.arguments?.find(a => a.name.value === "if")?.value;
            return value?.kind === Kind.BOOLEAN && (
              (d.name.value === "skip" && value.value) || (d.name.value === "include" && !value.value));
          })) continue;
          if (selection.kind === Kind.FIELD) {
            const key = selection.alias?.value ?? selection.name.value;
            const group = groups.get(key);
            if (group) group.push(selection);
            else groups.set(key, [selection]);
          } else {
            const fragment = selection.kind === Kind.INLINE_FRAGMENT ? selection : fragments.get(selection.name.value);
            if (!fragment) continue;
            const condition = fragment.typeCondition && schema.getType(fragment.typeCondition.name.value);
            if (!condition || condition === concrete || (isAbstractType(condition) && schema.isSubType(condition, concrete))) {
              collect(fragment.selectionSet);
            }
          }
        }
      }
      for (const set of sets) collect(set);
      widest = Math.max(widest, groups.size);
      if (atRoot) rootCount = groups.size;
      let total = groups.size;
      for (const group of groups.values()) {
        if (!complete) break;
        const name = group[0].name.value;
        const field = name === "__schema" ? SchemaMetaFieldDef : name === "__type" ? TypeMetaFieldDef : concrete.getFields()[name];
        if (!field) continue;
        const child = getNamedType(field.type);
        if (!isCompositeType(child)) continue;
        const children = new Set(group.flatMap(f => f.selectionSet ? [f.selectionSet] : []));
        if (children.size) total += measure(child, children, false);
      }
      greatestTotal = Math.max(total, greatestTotal);
    }
    return greatestTotal;
  }

  const total = measure(root, new Set([selectionSet]), true);
  return { total, widest, rootCount, complete };
}
