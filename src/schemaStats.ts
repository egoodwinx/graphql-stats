import {
  getNamedType, isEnumType, isInputObjectType, isInterfaceType, isIntrospectionType,
  isListType, isObjectType, isScalarType, isSpecifiedDirective, isSpecifiedScalarType,
  isUnionType, isWrappingType, type GraphQLSchema, type GraphQLType,
} from "graphql";

export function listWrappers(type: GraphQLType): number {
  let n = 0;
  while (isWrappingType(type)) {
    if (isListType(type)) n++;
    type = type.ofType;
  }
  return n;
}

export function schemaStats(schema: GraphQLSchema) {
  const customDirectives = schema.getDirectives().filter(d => !isSpecifiedDirective(d));
  const referenced = new Set<string>();
  const reference = (type: GraphQLType) => referenced.add(getNamedType(type).name);
  for (const directive of customDirectives) for (const arg of directive.args) reference(arg.type);
  const rootFields = (type: ReturnType<GraphQLSchema["getQueryType"]>) => type ? Object.keys(type.getFields()).length : 0;
  const s = {
    objectTypeCount: 0, interfaceTypeCount: 0, unionTypeCount: 0, enumTypeCount: 0,
    scalarTypeCount: 0, inputObjectTypeCount: 0, namedTypeCount: 0,
    outputFieldCount: 0, inputFieldCount: 0, fieldArgumentDefinitionCount: 0,
    queryRootFieldCount: rootFields(schema.getQueryType()), mutationRootFieldCount: rootFields(schema.getMutationType()),
    subscriptionRootFieldCount: rootFields(schema.getSubscriptionType()), customDirectiveCount: customDirectives.length,
    maxOutputFieldsPerType: 0, maxArgumentDefinitionsPerField: 0, listReturningFieldCount: 0,
    maxInputFieldsPerType: 0, maxValuesPerEnum: 0, maxUnionMemberCount: 0,
    maxInterfacePossibleTypeCount: 0, maxReturnTypeListDepth: 0,
  };
  const types = Object.values(schema.getTypeMap()).filter(t => !isIntrospectionType(t));
  for (const t of types) {
    if (isObjectType(t) || isInterfaceType(t)) {
      if (isObjectType(t)) s.objectTypeCount++;
      else {
        s.interfaceTypeCount++;
        s.maxInterfacePossibleTypeCount = Math.max(s.maxInterfacePossibleTypeCount, schema.getPossibleTypes(t).length);
      }
      const fields = Object.values(t.getFields());
      s.outputFieldCount += fields.length;
      s.maxOutputFieldsPerType = Math.max(s.maxOutputFieldsPerType, fields.length);
      for (const f of fields) {
        reference(f.type);
        for (const arg of f.args) reference(arg.type);
        s.fieldArgumentDefinitionCount += f.args.length;
        s.maxArgumentDefinitionsPerField = Math.max(s.maxArgumentDefinitionsPerField, f.args.length);
        const depth = listWrappers(f.type);
        if (depth) s.listReturningFieldCount++;
        s.maxReturnTypeListDepth = Math.max(s.maxReturnTypeListDepth, depth);
      }
    } else if (isUnionType(t)) {
      s.unionTypeCount++;
      s.maxUnionMemberCount = Math.max(s.maxUnionMemberCount, t.getTypes().length);
    } else if (isInputObjectType(t)) {
      s.inputObjectTypeCount++;
      const fields = Object.values(t.getFields());
      fields.forEach(f => reference(f.type));
      s.inputFieldCount += fields.length;
      s.maxInputFieldsPerType = Math.max(s.maxInputFieldsPerType, fields.length);
    } else if (isEnumType(t)) {
      s.enumTypeCount++;
      s.maxValuesPerEnum = Math.max(s.maxValuesPerEnum, t.getValues().length);
    }
  }
  s.scalarTypeCount = types.filter(t => isScalarType(t) && (!isSpecifiedScalarType(t) || referenced.has(t.name) || t.astNode)).length;
  s.namedTypeCount = s.objectTypeCount + s.interfaceTypeCount + s.unionTypeCount + s.enumTypeCount + s.scalarTypeCount + s.inputObjectTypeCount;
  return s;
}
