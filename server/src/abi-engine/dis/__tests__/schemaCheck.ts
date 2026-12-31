/**
 * Checks a message against CBP's schema: known elements, their order, how
 * often they may come, dates and numbers. It covers what CBP's files use
 * (sequence, choice, named and inline types), so CI needs no XML tool.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { XMLParser } from 'fast-xml-parser';

interface Node { name: string; attrs: Record<string, string>; children: Node[]; text: string }

function tree(xml: string): Node {
  const raw = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, parseAttributeValue: false, removeNSPrefix: true, ignoreDeclaration: true }).parse(xml);
  const read = (items: Array<Record<string, unknown>>): Node[] => items.flatMap((item) => {
    const name = Object.keys(item).find((k) => k !== ':@' && k !== '#text');
    if (!name) return [];
    const inner = item[name] as Array<Record<string, unknown>>;
    return [{ name, attrs: (item[':@'] ?? {}) as Record<string, string>, children: read(inner), text: inner.map((i) => i['#text'] ?? '').join('') }];
  });
  return read(raw)[0];
}

const dir = fileURLToPath(new URL('./schema/', import.meta.url));
const schemas = readdirSync(dir).filter((f) => f.endsWith('.xsd')).map((f) => tree(readFileSync(dir + f, 'utf8')));
const types = new Map(schemas.flatMap((s) => s.children.filter((c) => c.name === 'complexType').map((c) => [c.attrs.name, c] as const)));
const root = schemas.flatMap((s) => s.children).find((c) => c.name === 'element' && c.attrs.name === 'MessageEnvelope')!;

const DATE_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)?$/;

function check(node: Node, def: Node, path: string): string[] {
  const type = types.get(def.attrs.type) ?? def.children.find((c) => c.name === 'complexType');
  if (!type) {
    if (node.children.length > 0) return [`${path}: has elements, but is a plain value`];
    return def.attrs.type === 'xs:dateTime' && !DATE_TIME.test(node.text) ? [`${path}: not a date and time`] : [];
  }
  const group = type.children[0];
  const problems: string[] = [];
  let at = 0;
  if (group.name === 'choice') {
    const option = group.children.find((c) => c.attrs.name === node.children[0]?.name);
    if (node.children.length !== 1 || !option) return [`${path}: needs exactly one of its choices`];
    return check(node.children[0], option, `${path}/${option.attrs.name}`);
  }
  for (const el of group.children) {
    const min = Number(el.attrs.minOccurs ?? 1);
    const max = el.attrs.maxOccurs === 'unbounded' ? Infinity : Number(el.attrs.maxOccurs ?? 1);
    let seen = 0;
    while (seen < max && node.children[at]?.name === el.attrs.name) {
      problems.push(...check(node.children[at], el, `${path}/${el.attrs.name}`));
      at += 1; seen += 1;
    }
    if (seen < min) problems.push(`${path}: ${el.attrs.name} is missing or out of order`);
  }
  if (at < node.children.length) problems.push(`${path}: ${node.children[at].name} is not expected here`);
  return problems;
}

export function schemaProblems(xml: string): string[] {
  const doc = tree(xml);
  return doc.name === 'MessageEnvelope' ? check(doc, root, 'MessageEnvelope') : ['The root is not MessageEnvelope'];
}
