import { parse } from 'acorn';
import type { CallExpression, Identifier, Node, Pattern } from 'estree';

function isNode(value:unknown):value is Node {
  return typeof value==='object'&&value!==null&&'type' in value&&typeof value.type==='string';
}
function* syntaxNodes(node:Node,parent?:Node):Generator<readonly [Node,Node|undefined]> {
  yield [node,parent];
  for(const value of Object.values(node as unknown as Record<string,unknown>)){
    if(Array.isArray(value)){for(const child of value)if(isNode(child))yield* syntaxNodes(child,node);}
    else if(isNode(value))yield* syntaxNodes(value,node);
  }
}
function closedRegistration(call:CallExpression):boolean {
  const callback=call.arguments.at(-1);
  return (callback?.type==='ArrowFunctionExpression'||callback?.type==='FunctionExpression')&&callback.params.length===0;
}
/** Only direct test registration with an opaque-context-free callback is covered. */
function closedNodeTestCalls(root:Node):boolean {
  const parents=new Map(syntaxNodes(root)),aliases=new Map<string,Identifier>();
  for(const [node,parent] of parents){
    if(node.type!=='CallExpression'||node.callee.type!=='Identifier'||node.callee.name!=='require'
      ||node.arguments.length!==1||node.arguments[0]?.type!=='Literal'||node.arguments[0].value!=='node:test')continue;
    if(parent?.type==='CallExpression'&&parent.callee===node){if(!closedRegistration(parent))return false;continue;}
    if(parent?.type!=='VariableDeclarator'||parent.init!==node||parent.id.type!=='Identifier')return false;
    const declaration=parents.get(parent);
    if(declaration?.type!=='VariableDeclaration'||declaration.kind!=='const'||aliases.has(parent.id.name))return false;
    aliases.set(parent.id.name,parent.id);
  }
  for(const [node,parent] of parents){
    if(node.type!=='Identifier'||!aliases.has(node.name)||aliases.get(node.name)===node)continue;
    if(parent?.type!=='CallExpression'||parent.callee!==node||!closedRegistration(parent))return false;
  }
  return true;
}

interface Scope { readonly parent:Scope|null;readonly bindings:Set<string>;functionScope?:Scope }
const pureGlobals=new Set(['undefined','NaN','Infinity','Array','BigInt','Boolean','Number','Object','String','JSON','Math','RegExp']);
const forbiddenMembers=new Set(['constructor','__proto__','prototype']);
function scope(parent:Scope|null,isFunction=false):Scope {
  const result:Scope={parent,bindings:new Set()};
  result.functionScope=isFunction||!parent?result:parent.functionScope??parent;return result;
}
function children(node:Node):Node[] {
  const result:Node[]=[];
  for(const value of Object.values(node as unknown as Record<string,unknown>)){
    if(Array.isArray(value)){for(const child of value)if(isNode(child))result.push(child);}
    else if(isNode(value))result.push(value);
  }
  return result;
}
/** Bind actual lexical scopes, so an unrelated helper cannot hide an ambient input. */
function lexicalScopes(root:Node):{scopes:Map<Node,Scope>;declarations:Set<Node>} {
  const scopes=new Map<Node,Scope>(),declarations=new Set<Node>();
  const bind=(pattern:Pattern,current:Scope):void=>{
    if(pattern.type==='Identifier'){current.bindings.add(pattern.name);declarations.add(pattern);}
    else if(pattern.type==='RestElement')bind(pattern.argument,current);
    else if(pattern.type==='AssignmentPattern')bind(pattern.left,current);
    else if(pattern.type==='ArrayPattern'){for(const element of pattern.elements)if(element)bind(element,current);}
    else if(pattern.type==='ObjectPattern'){for(const property of pattern.properties)bind(property.type==='RestElement'?property.argument:property.value as Pattern,current);}
  };
  const walk=(node:Node,parentScope:Scope):void=>{
    let current=parentScope;
    if(node.type==='FunctionDeclaration'||node.type==='FunctionExpression'||node.type==='ArrowFunctionExpression'){
      if(node.type==='FunctionDeclaration'&&node.id)bind(node.id,parentScope);
      current=scope(parentScope,true);
      if(node.type==='FunctionExpression'&&node.id)bind(node.id,current);
      for(const parameter of node.params)bind(parameter,current);
    }else if(node.type==='BlockStatement'||node.type==='CatchClause'){
      current=scope(parentScope);if(node.type==='CatchClause'&&node.param)bind(node.param,current);
    }
    scopes.set(node,current);
    if(node.type==='VariableDeclaration')for(const declaration of node.declarations)bind(declaration.id,node.kind==='var'?current.functionScope??current:current);
    if(node.type==='ClassDeclaration'&&node.id)bind(node.id,current);
    for(const child of children(node))walk(child,current);
  };
  walk(root,scope(null,true));return {scopes,declarations};
}
function isBound(name:string,current:Scope|undefined):boolean {
  for(let binding=current;binding;binding=binding.parent??undefined)if(binding.bindings.has(name))return true;
  return false;
}
function reference(node:Identifier,parent:Node|undefined,declarations:Set<Node>):boolean {
  if(declarations.has(node))return false;
  if(parent?.type==='MemberExpression'&&!parent.computed&&parent.property===node)return false;
  if(parent?.type==='Property'&&!parent.computed&&parent.key===node)return false;
  if((parent?.type==='MethodDefinition'||parent?.type==='PropertyDefinition')&&!parent.computed&&parent.key===node)return false;
  if((parent?.type==='LabeledStatement'||parent?.type==='BreakStatement'||parent?.type==='ContinueStatement')&&parent.label===node)return false;
  return true;
}
/** Syntax-only coverage of inspected CJS sources. Inert text never supplies dependencies. */
export function executionSourceDependencies(source:string):{readonly covered:boolean;readonly requires:readonly string[]} {
  let root:Node;
  try{root=parse(source,{ecmaVersion:'latest',sourceType:'script'}) as unknown as Node;}
  catch{return {covered:false,requires:[]};}
  const {scopes,declarations}=lexicalScopes(root),requires:string[]=[];
  let covered=closedNodeTestCalls(root);
  for(const [node,parent] of syntaxNodes(root)){
    if(node.type==='ThisExpression'||node.type==='WithStatement'||node.type==='MetaProperty')covered=false;
    if(node.type==='MemberExpression'){
      const property=!node.computed&&node.property.type==='Identifier'?node.property.name:node.property.type==='Literal'?node.property.value:null;
      if(property===null||forbiddenMembers.has(String(property)))covered=false;
    }
    if(node.type!=='Identifier'||!reference(node,parent,declarations)||isBound(node.name,scopes.get(node)))continue;
    if(node.name==='require'){
      if(parent?.type!=='CallExpression'||parent.callee!==node||parent.arguments.length!==1
        ||parent.arguments[0]?.type!=='Literal'||typeof parent.arguments[0].value!=='string')covered=false;
      else requires.push(parent.arguments[0].value);
    }else if(node.name==='module'){
      if(parent?.type!=='MemberExpression'||parent.object!==node||parent.computed||parent.property.type!=='Identifier'||parent.property.name!=='exports')covered=false;
    }else if(!pureGlobals.has(node.name)&&node.name!=='exports')covered=false;
  }
  return {covered,requires};
}
