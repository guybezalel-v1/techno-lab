/** A small JSON Schema validator: the subset the studio uses, with messages people can read. */
export interface Schema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  enum?: readonly (string | number)[];
  const?: string | number | boolean;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  oneOf?: readonly Schema[];
}

export function validate(schema: Schema, value: unknown, path = 'value'): string[] {
  if (schema.oneOf) {
    // Objects that share a tag report the errors of the branch with the matching tag, not of all branches.
    const tag = isObject(value) ? (value as Record<string, unknown>).op : undefined;
    const branch = schema.oneOf.find((s) => s.properties?.op?.const !== undefined && s.properties.op.const === tag);
    if (branch) return validate(branch, value, path);
    const known = schema.oneOf.map((s) => s.properties?.op?.const).filter((x) => x !== undefined);
    if (known.length) return [`${path}.op must be one of ${known.join(', ')}`];
    return schema.oneOf.some((s) => validate(s, value, path).length === 0) ? [] : [`${path} does not match any allowed form`];
  }
  if (schema.const !== undefined && value !== schema.const) return [`${path} must be ${JSON.stringify(schema.const)}`];
  if (schema.enum && !schema.enum.includes(value as string)) return [`${path} must be one of ${schema.enum.join(', ')}`];
  const out: string[] = [];
  switch (schema.type) {
    case 'object': {
      if (!isObject(value)) return [`${path} must be an object`];
      const v = value as Record<string, unknown>;
      for (const key of schema.required ?? []) if (v[key] === undefined) out.push(`${path}.${key} is missing`);
      for (const [key, x] of Object.entries(v)) {
        const s = schema.properties?.[key];
        if (s) {
          if (x !== undefined) out.push(...validate(s, x, `${path}.${key}`));
        } else if (schema.additionalProperties === false) out.push(`${path}.${key} is not allowed`);
      }
      return out;
    }
    case 'array': {
      if (!Array.isArray(value)) return [`${path} must be a list`];
      if (schema.minItems !== undefined && value.length < schema.minItems) out.push(`${path} needs at least ${schema.minItems} entries`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems) out.push(`${path} allows at most ${schema.maxItems} entries`);
      if (schema.items) value.slice(0, 2000).forEach((x, i) => out.push(...validate(schema.items as Schema, x, `${path}[${i}]`)));
      return out;
    }
    case 'string':
      if (typeof value !== 'string') return [`${path} must be text`];
      if (schema.maxLength !== undefined && value.length > schema.maxLength) out.push(`${path} is longer than ${schema.maxLength} characters`);
      return out;
    case 'boolean':
      return typeof value === 'boolean' ? out : [`${path} must be true or false`];
    case 'integer':
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return [`${path} must be a number`];
      if (schema.type === 'integer' && !Number.isInteger(value)) out.push(`${path} must be a whole number`);
      if (schema.minimum !== undefined && value < schema.minimum) out.push(`${path} must be ${schema.minimum} or more`);
      if (schema.maximum !== undefined && value > schema.maximum) out.push(`${path} must be ${schema.maximum} or less`);
      return out;
    default:
      return out;
  }
}

const isObject = (x: unknown): boolean => typeof x === 'object' && x !== null && !Array.isArray(x);
