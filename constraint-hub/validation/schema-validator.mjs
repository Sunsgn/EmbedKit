import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const here = dirname(fileURLToPath(import.meta.url));
const schemaDirectory = join(here, '../schemas');
const schemas = new Map();
for (const name of readdirSync(schemaDirectory).filter(value => value.endsWith('.json')).sort()) {
  schemas.set(name, JSON.parse(readFileSync(join(schemaDirectory, name), 'utf8')));
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
for (const schema of schemas.values()) ajv.addSchema(schema);

const validators = new Map();

export function schema(name) {
  const value = schemas.get(name);
  if (!value) throw new Error(`Unknown schema: ${name}`);
  return structuredClone(value);
}

function pointer(root, fragment) {
  if (!fragment || fragment === '#') return root;
  return fragment.replace(/^#\//, '').split('/').reduce((value, part) => value[part.replace(/~1/g, '/').replace(/~0/g, '~')], root);
}

function bundleExternal(value) {
  if (Array.isArray(value)) return value.map(bundleExternal);
  if (!value || typeof value !== 'object') return value;
  if (typeof value.$ref === 'string' && !value.$ref.startsWith('#')) {
    const [id, fragment = ''] = value.$ref.split('#');
    const target = [...schemas.values()].find(candidate => candidate.$id === id);
    if (!target) throw new Error(`Cannot bundle unresolved schema reference: ${value.$ref}`);
    const resolved = structuredClone(pointer(target, fragment ? `#${fragment}` : '#'));
    if (resolved && typeof resolved === 'object') {
      delete resolved.$schema;
      delete resolved.$id;
      delete resolved.title;
    }
    return bundleExternal(resolved);
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, bundleExternal(child)]));
}

export function bundledSchema(name) {
  return bundleExternal(schema(name));
}

export function validate(name, value) {
  let validator = validators.get(name);
  if (!validator) {
    const definition = schemas.get(name);
    if (!definition) throw new Error(`Unknown schema: ${name}`);
    validator = ajv.getSchema(definition.$id) || ajv.compile(definition);
    validators.set(name, validator);
  }
  const valid = validator(value);
  return {
    valid,
    errors: valid ? [] : validator.errors.map(error => ({ instancePath: error.instancePath, keyword: error.keyword, message: error.message })),
  };
}
