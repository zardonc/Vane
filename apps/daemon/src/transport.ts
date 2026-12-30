/** Host probe results, not an assumption based on a CLI name or version. */
export interface HostMcpCapabilities {
  readonly streamableHttp: 'supported'|'unsupported'|'unknown';
  readonly stdio: 'supported'|'unsupported'|'unknown';
}
export function selectMcpTransport(capabilities: HostMcpCapabilities): 'streamable_http'|'stdio_bridge'|'unavailable' {
  if (capabilities.streamableHttp === 'supported') return 'streamable_http';
  if (capabilities.stdio === 'supported') return 'stdio_bridge';
  return 'unavailable';
}
