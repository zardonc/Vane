/** Historical recording metadata only; never an admission policy. */
export interface SupportedVersionPolicy {
  readonly minInclusive: string;
  readonly maxExclusive: string;
  readonly evidence: string;
}
export interface DoctorCandidate {
  readonly command: string;
  readonly identity: string;
  readonly capabilities: readonly string[];
  readonly versionPolicy?: SupportedVersionPolicy;
}
export interface DiagnosticProbe {
  readonly status: 'ok' | 'failed' | 'unknown' | 'not_run';
  /** Safe user-facing instructions only; never credentials or raw process output. */
  readonly guidance: string;
}
/** OS/process/protocol boundaries. Implementations must be bounded, read-only and credential-safe. */
export interface DoctorOperations {
  discover(command: string): Promise<readonly string[]>;
  version(path: string, candidate: DoctorCandidate): Promise<string>;
  authenticate(path: string, candidate: DoctorCandidate): Promise<DiagnosticProbe>;
  handshake(path: string, candidate: DoctorCandidate): Promise<DiagnosticProbe>;
}
export interface DoctorEntry {
  readonly command: string;
  readonly path: string;
  readonly version?: string;
  readonly support: 'supported' | 'unsupported' | 'unknown';
  readonly authentication: DiagnosticProbe;
  readonly handshake: DiagnosticProbe;
  readonly capabilities: readonly string[];
  readonly guidance: string;
}
export interface DoctorReport {
  readonly identity: string;
  readonly state: 'green' | 'yellow' | 'red';
  readonly ready: boolean;
  readonly entries: readonly DoctorEntry[];
  readonly guidance: string;
}


export class AgentDoctor {
  constructor(private readonly operations: DoctorOperations) {}

  private async probe(operation: () => Promise<DiagnosticProbe>, label: string): Promise<DiagnosticProbe> {
    try { return await operation(); }
    catch { return { status: 'failed', guidance: `${label} probe failed; check the CLI directly using its documented diagnostics.` }; }
  }

  async diagnose(candidates: readonly DoctorCandidate[]): Promise<readonly DoctorReport[]> {
    const groups = new Map<string, DoctorEntry[]>();
    const guidance = new Map<string, string>();
    for (const candidate of candidates) {
      const identity = candidate.command === 'codex' || candidate.command === 'codex-acp' ? 'codex' : candidate.identity;
      const entries = groups.get(identity) ?? [];
      groups.set(identity, entries);
      let paths: readonly string[];
      try { paths = await this.operations.discover(candidate.command); }
      catch { guidance.set(identity, 'Executable discovery failed; check PATH and executable permissions.'); continue; }
      for (const path of paths) {
        if (entries.some((entry) => entry.path === path && entry.command === candidate.command)) continue;
        let output = '';
        let versionFailed = false;
        try { output = await this.operations.version(path, candidate); }
        catch { versionFailed = true; }
        const version = output.trim().match(/^(?:[\w-]+\s+)?(\d+\.\d+\.\d+)$/)?.[1];
        const authentication = await this.probe(() => this.operations.authenticate(path, candidate), 'Authentication');
        const handshake = await this.probe(() => this.operations.handshake(path, candidate), 'Handshake');
        const supported = handshake.status === 'ok' ? 'supported' : handshake.status === 'failed' ? 'unsupported' : 'unknown';
        entries.push(Object.freeze({ command: candidate.command, path, ...(version ? { version } : {}), support: supported,
          authentication: Object.freeze({ ...authentication }), handshake: Object.freeze({ ...handshake }), capabilities: Object.freeze([...candidate.capabilities]),
          guidance: versionFailed ? 'Executable version probe failed; check the command and its version diagnostic.'
            : 'Review authentication and required command/handshake diagnostics; version is evidence only.' }));
      }
    }
    const reports: DoctorReport[] = [...groups].map(([identity, entries]) => {
      const ready = entries.some((entry) => entry.support === 'supported' && entry.authentication.status === 'ok' && entry.handshake.status === 'ok');
      return Object.freeze({ identity, entries: Object.freeze(entries), ready, state: ready ? 'green' : entries.length ? 'yellow' : 'red',
        guidance: guidance.get(identity) ?? (entries.length ? 'Review each entry before selecting an execution path.' : 'Executable not found; install the tool or configure PATH.') });
    });
    return Object.freeze(reports);
  }
}
