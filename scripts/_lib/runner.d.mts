export interface Runner {
  db: (query: string) => Promise<string>;
  dbRows: <T = Record<string, unknown>>(query: string) => Promise<T[]>;
  check: (cond: unknown, message: string) => void;
  step: (name: string) => void;
  sleep: (ms: number) => Promise<void>;
  waitFor: <T>(what: string, fn: () => T | Promise<T>, timeoutMs?: number) => Promise<T>;
  close: () => Promise<void>;
}

export interface RunnerOptions {
  connectionString?: string;
  pollMs?: number;
  timeoutMs?: number;
}

export declare function createRunner(options?: RunnerOptions): Runner;
export declare const check: Runner["check"];
export declare const step: Runner["step"];
export declare const sleep: Runner["sleep"];
