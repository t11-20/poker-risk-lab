/**
 * A small JSON Schema checker for the keywords `schemas.ts` uses, because this package cannot depend
 * on Ajv. It reads a schema strictly, with no type coercion, so it says what a schema admits and not
 * what the API accepts: the API's Ajv runs with `coerceTypes: 'array'`, and
 * `apps/api/test/properties/quiz-attempt-validation.test.ts` checks bodies through it. It throws on any
 * keyword or `type` form it does not implement, so a schema that grows one fails, not half-checked.
 */

type Schema = Readonly<Record<string, unknown>>;

const IMPLEMENTED = new Set([
  '$id',
  'type',
  'const',
  'enum',
  'properties',
  'required',
  'additionalProperties',
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'items',
  'minItems',
  'maxItems',
  'oneOf',
  'discriminator',
]);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function typeHolds(type: string, value: unknown): boolean {
  switch (type) {
    case 'object':
      return isPlainObject(value);
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    default:
      throw new Error(`schema-check: type "${type}" is not implemented`);
  }
}

/** Every reason `value` fails `schema`, as `path: reason`. Empty means valid. */
export function schemaErrors(schema: Schema, value: unknown, path = ''): string[] {
  for (const key of Object.keys(schema)) {
    if (!IMPLEMENTED.has(key))
      throw new Error(`schema-check: keyword "${key}" at ${path || '/'} is not implemented`);
  }
  const errors: string[] = [];
  const at = path || '/';
  if ('type' in schema && typeof schema['type'] !== 'string')
    throw new Error(`schema-check: a type that is not one string at ${path || '/'} is not implemented`);
  if (typeof schema['type'] === 'string' && !typeHolds(schema['type'], value)) {
    return [`${at}: not ${schema['type']}`];
  }
  if ('const' in schema && value !== schema['const']) errors.push(`${at}: not ${String(schema['const'])}`);
  if (Array.isArray(schema['enum']) && !schema['enum'].includes(value)) errors.push(`${at}: not in enum`);

  if (typeof value === 'string') {
    const length = [...value].length;
    if (typeof schema['minLength'] === 'number' && length < schema['minLength'])
      errors.push(`${at}: too short`);
    if (typeof schema['maxLength'] === 'number' && length > schema['maxLength'])
      errors.push(`${at}: too long`);
    if (typeof schema['pattern'] === 'string' && !new RegExp(schema['pattern'], 'u').test(value)) {
      errors.push(`${at}: pattern`);
    }
  }
  if (typeof value === 'number') {
    if (typeof schema['minimum'] === 'number' && value < schema['minimum'])
      errors.push(`${at}: below minimum`);
    if (typeof schema['maximum'] === 'number' && value > schema['maximum'])
      errors.push(`${at}: above maximum`);
  }
  if (Array.isArray(value)) {
    if (typeof schema['minItems'] === 'number' && value.length < schema['minItems'])
      errors.push(`${at}: too few`);
    if (typeof schema['maxItems'] === 'number' && value.length > schema['maxItems'])
      errors.push(`${at}: too many`);
    if (isPlainObject(schema['items'])) {
      const items = schema['items'];
      for (const [index, item] of value.entries())
        errors.push(...schemaErrors(items, item, `${path}/${index}`));
    }
  }
  if (isPlainObject(value)) {
    const properties = isPlainObject(schema['properties']) ? schema['properties'] : {};
    for (const name of Array.isArray(schema['required']) ? schema['required'] : []) {
      if (!Object.hasOwn(value, String(name))) errors.push(`${path}/${String(name)}: required`);
    }
    for (const [name, child] of Object.entries(value)) {
      const rule = properties[name];
      if (isPlainObject(rule)) errors.push(...schemaErrors(rule, child, `${path}/${name}`));
      else if (schema['additionalProperties'] === false) errors.push(`${path}/${name}: not allowed`);
    }
  }
  if (Array.isArray(schema['oneOf'])) {
    const discriminator = schema['discriminator'];
    if (isPlainObject(discriminator)) {
      const name = String(discriminator['propertyName']);
      for (const branch of schema['oneOf']) {
        const rule =
          isPlainObject(branch) && isPlainObject(branch['properties']) ? branch['properties'][name] : null;
        if (!isPlainObject(rule) || !('const' in rule)) {
          throw new Error(`schema-check: a discriminated branch at ${at} has no const "${name}"`);
        }
      }
    }
    const passing = schema['oneOf'].filter(
      (branch) => isPlainObject(branch) && schemaErrors(branch, value, path).length === 0,
    );
    if (passing.length !== 1) errors.push(`${at}: ${passing.length} oneOf branches match`);
  }
  return errors;
}

export const accepts = (schema: Schema, value: unknown): boolean => schemaErrors(schema, value).length === 0;
