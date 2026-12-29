import { parse } from 'acorn';
import type { CallExpression, Identifier, Node, Pattern } from 'estree';
function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';
}
function* syntaxNodes(node: Node, parent?: Node): Generator<readonly [
  Node,
  Node | undefined
]> {
  yield [node, parent];
  for (const child of children(node))
    yield* syntaxNodes(child, node);
}
function closedRegistration(call: CallExpression): boolean {
  const callback = call.arguments.at(-1);
  return (callback?.type === 'ArrowFunctionExpression' || callback?.type === 'FunctionExpression') && callback.params.length === 0;
}
/** Only direct test registration with an opaque-context-free callback is covered. */
function closedNodeTestCalls(root: Node, scopes: Map<Node, Scope>, declarations: Set<Node>): boolean {
  const parents = new Map(syntaxNodes(root)), aliases = new Map<Scope, Set<string>>();
  for (const [node, parent] of parents) {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'require'
      || resolveBinding(node.callee.name, scopes.get(node.callee))
      || node.arguments.length !== 1 || node.arguments[0]?.type !== 'Literal' || node.arguments[0].value !== 'node:test')
      continue;
    if (parent?.type === 'CallExpression' && parent.callee === node) {
      if (!closedRegistration(parent))
        return false;
      continue;
    }
    if (parent?.type !== 'VariableDeclarator' || parent.init !== node || parent.id.type !== 'Identifier')
      return false;
    const declaration = parents.get(parent);
    const binding = resolveBinding(parent.id.name, scopes.get(parent.id));
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const' || !binding)
      return false;
    const names = aliases.get(binding) ?? new Set<string>();
    names.add(parent.id.name);
    aliases.set(binding, names);
  }
  for (const [node, parent] of parents) {
    if (node.type !== 'Identifier' || !reference(node, parent, declarations))
      continue;
    const binding = resolveBinding(node.name, scopes.get(node));
    if (!binding || !aliases.get(binding)?.has(node.name))
      continue;
    if (parent?.type !== 'CallExpression' || parent.callee !== node || !closedRegistration(parent))
      return false;
  }
  return true;
}
interface Scope {
  readonly parent: Scope | null;
  readonly bindings: Set<string>;
  functionScope?: Scope;
}
const pureGlobals = new Set(['undefined', 'NaN', 'Infinity', 'Array', 'BigInt', 'Boolean', 'Number', 'Object', 'String', 'JSON', 'Math', 'RegExp']);
const forbiddenMembers = new Set(['constructor', '__proto__', 'prototype', 'caller', 'callee', 'arguments',
  'getPrototypeOf', 'setPrototypeOf', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors',
  '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);
function scope(parent: Scope | null, isFunction = false): Scope {
  const result: Scope = { parent, bindings: new Set() };
  result.functionScope = isFunction || !parent ? result : parent.functionScope ?? parent;
  return result;
}
function children(node: Node): Node[] {
  const result: Node[] = [];
  for (const value of Object.values(node as unknown as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      for (const child of value)
        if (isNode(child))
          result.push(child);
    }
    else if (isNode(value))
      result.push(value);
  }
  return result;
}
/** Bind actual lexical scopes, so an unrelated helper cannot hide an ambient input. */
function lexicalScopes(root: Node): {
  scopes: Map<Node, Scope>;
  declarations: Set<Node>;
} {
  const scopes = new Map<Node, Scope>(), declarations = new Set<Node>();
  const bind = (pattern: Pattern, current: Scope): void => {
    if (pattern.type === 'Identifier') {
      current.bindings.add(pattern.name);
      declarations.add(pattern);
    }
    else if (pattern.type === 'RestElement')
      bind(pattern.argument, current);
    else if (pattern.type === 'AssignmentPattern')
      bind(pattern.left, current);
    else if (pattern.type === 'ArrayPattern') {
      for (const element of pattern.elements)
        if (element)
          bind(element, current);
    }
    else if (pattern.type === 'ObjectPattern') {
      for (const property of pattern.properties)
        bind(property.type === 'RestElement' ? property.argument : property.value as Pattern, current);
    }
  };
  const walk = (node: Node, parentScope: Scope): void => {
    let current = parentScope;
    let functionBody: Node | undefined, bodyScope: Scope | undefined;
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      if (node.type === 'FunctionDeclaration' && node.id)
        bind(node.id, parentScope);
      current = scope(parentScope, true);
      if (node.type === 'FunctionExpression' && node.id)
        bind(node.id, current);
      for (const parameter of node.params)
        bind(parameter, current);
      // Parameter initializers cannot see var/function declarations in the body.
      if (node.params.some(parameter => parameter.type !== 'Identifier')) {
        functionBody = node.body;
        bodyScope = scope(current, true);
      }
    }
    else if (node.type === 'ClassExpression') {
      current = scope(parentScope);
      if (node.id)
        bind(node.id, current);
    }
    else if (node.type === 'StaticBlock') {
      current = scope(parentScope, true);
    }
    else if (node.type === 'BlockStatement' || node.type === 'CatchClause' || node.type === 'ForStatement'
      || node.type === 'ForInStatement' || node.type === 'ForOfStatement' || node.type === 'SwitchStatement') {
      current = scope(parentScope);
      if (node.type === 'CatchClause' && node.param)
        bind(node.param, current);
    }
    scopes.set(node, current);
    if (node.type === 'VariableDeclaration')
      for (const declaration of node.declarations)
        bind(declaration.id, node.kind === 'var' ? current.functionScope ?? current : current);
    if (node.type === 'ClassDeclaration' && node.id)
      bind(node.id, current);
    for (const child of children(node)) {
      const childScope = child === functionBody && bodyScope ? bodyScope
        : node.type === 'SwitchStatement' && child === node.discriminant ? parentScope : current;
      walk(child, childScope);
    }
  };
  walk(root, scope(null, true));
  return { scopes, declarations };
}
function resolveBinding(name: string, current: Scope | undefined): Scope | undefined {
  for (let binding = current; binding; binding = binding.parent ?? undefined)
    if (binding.bindings.has(name))
      return binding;
  return undefined;
}
function reference(node: Identifier, parent: Node | undefined, declarations: Set<Node>): boolean {
  if (declarations.has(node))
    return false;
  if (parent?.type === 'MemberExpression' && !parent.computed && parent.property === node)
    return false;
  if (parent?.type === 'Property' && !parent.computed && parent.key === node)
    return false;
  if ((parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') && !parent.computed && parent.key === node)
    return false;
  if ((parent?.type === 'LabeledStatement' || parent?.type === 'BreakStatement' || parent?.type === 'ContinueStatement') && parent.label === node)
    return false;
  return true;
}
function propertyName(key: Node, computed: boolean): string | null {
  if (!computed && key.type === 'Identifier')
    return key.name;
  if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number'))
    return String(key.value);
  return null;
}
/** Syntax-only coverage of inspected CJS sources. Inert text never supplies dependencies. */
export function executionSourceDependencies(source: string): {
  readonly covered: boolean;
  readonly requires: readonly string[];
} {
  let root: Node;
  try {
    root = parse(source, { ecmaVersion: 'latest', sourceType: 'script' }) as unknown as Node;
  }
  catch {
    return { covered: false, requires: [] };
  }
  const { scopes, declarations } = lexicalScopes(root), requires: string[] = [];
  // Root declarations can redeclare CommonJS wrapper parameters without replacing them.
  const wrapperNames = ['require', 'module', 'exports', '__filename', '__dirname'];
  let covered = !wrapperNames.some(name => scopes.get(root)?.bindings.has(name)) && closedNodeTestCalls(root, scopes, declarations);
  for (const [node, parent] of syntaxNodes(root)) {
    if (node.type === 'ThisExpression' || node.type === 'WithStatement' || node.type === 'MetaProperty' || node.type === 'ImportExpression')
      covered = false;
    if (node.type === 'MemberExpression') {
      const property = propertyName(node.property, node.computed);
      if (property === null || forbiddenMembers.has(property))
        covered = false;
    }
    if (node.type === 'Property' && parent?.type === 'ObjectPattern') {
      const property = propertyName(node.key, node.computed);
      if (property === null || forbiddenMembers.has(property))
        covered = false;
    }
    if (node.type !== 'Identifier' || !reference(node, parent, declarations) || resolveBinding(node.name, scopes.get(node)))
      continue;
    if (node.name === 'require') {
      if (parent?.type !== 'CallExpression' || parent.callee !== node || parent.arguments.length !== 1
        || parent.arguments[0]?.type !== 'Literal' || typeof parent.arguments[0].value !== 'string')
        covered = false;
      else
        requires.push(parent.arguments[0].value);
    }
    else if (node.name === 'module') {
      if (parent?.type !== 'MemberExpression' || parent.object !== node || parent.computed || parent.property.type !== 'Identifier' || parent.property.name !== 'exports')
        covered = false;
    }
    else if (!pureGlobals.has(node.name) && node.name !== 'exports')
      covered = false;
  }
  return { covered, requires };
}
