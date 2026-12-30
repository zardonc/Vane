/** Recursively freeze protocol/runtime snapshots, including cyclic diagnostic payloads. */
export function freeze<T>(value:T,seen=new WeakSet<object>()):T {
  if(value&&typeof value==='object'&&!seen.has(value)){
    seen.add(value);for(const child of Object.values(value))freeze(child,seen);Object.freeze(value);
  }
  return value;
}
