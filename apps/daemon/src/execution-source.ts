import { parse } from 'acorn';
import type { CallExpression, Identifier, Node } from 'estree';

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
export function hasClosedNodeTestCalls(source:string):boolean {
  let root:Node;
  try{root=parse(source,{ecmaVersion:'latest',sourceType:'script'}) as unknown as Node;}
  catch{return false;}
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
