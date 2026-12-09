export interface Runner {
  db: (query: string) => string;
  check: (cond: unknown, message: string) => void;
  step: (name: string) => void;
  sleep: (ms: number) => Promise<void>;
  waitFor: <T>(what: string, fn: () => T | Promise<T>, timeoutMs?: number) => Promise<T>;
}

export interface RunnerOptions {
  postgresContainer?: string;
  pollMs?: number;
  timeoutMs?: number;
}

export declare function createRunner(options?: RunnerOptions): Runner;
export declare const check: Runner["check"];
export declare const step: Runner["step"];
export declare const sleep: Runner["sleep"];
