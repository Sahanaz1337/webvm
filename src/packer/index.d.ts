export interface BuildOptions {
  input: string;
  output: string;
  /** Partial project settings. The packer applies defaults and validates fields. */
  config?: object;
  strict?: boolean;
  /** Stop before publication on native syntax, dynamic scope or AST fallback. */
  failOnFallback?: boolean;
  /** Output size budget in bytes, expressed as a non-negative safe integer. */
  maxBytes?: number;
}

export interface BuildEntry {
  /** Input-relative path with forward slashes. */
  path: string;
  bytes: number;
  action: 'copy' | 'keep' | 'javascript' | 'html';
}

export interface FunctionDecision {
  file: string;
  name: string;
  /** Actual root selector name, which can be (anonymous) for inferred names. */
  selectorName: string;
  /** Both line and column start at 1 in the original file. */
  line: number;
  column: number;
  status: 'nested' | 'single' | 'fallback' | 'skipped';
  reason: string;
  detail?: string;
  /** Original realm is required for a direct call or an outer name lookup. */
  nativeScope?: 'direct_eval' | 'with';
}

export interface FunctionCoverage {
  total: number;
  nested: number;
  single: number;
  fallback: number;
  skipped: number;
  functions: FunctionDecision[];
  dynamicScopeFiles: string[];
}

interface BuildInfo {
  diagnostics: Array<{ path: string; code: 'ignored' | 'alias'; message: string }>;
  inPlace: boolean;
  /** Number of input files, excluding generated assets. */
  files: number;
  inputBytes: number;
  generated: string[];
  /** Script paths kept byte-for-byte by file selection when transformations are active. */
  preservedScripts: string[];
  warnings: string[];
}

export interface BuildPlan extends BuildInfo {
  input: string;
  output: string;
  entries: BuildEntry[];
}

export interface BuildSummary extends BuildInfo {
  coverage: FunctionCoverage;
  /** Number of files with at least one virtualized function. */
  transformed: number;
  /** Number of virtualized functions. */
  virtualized: number;
  /** Paths without VM definitions, including AST-only transformations. */
  skipped: string[];
  /** Relative file paths mapped to SHA-256 hex digests. Empty when disabled. */
  manifest: Record<string, string>;
  outputBytes: number;
  durationMs: number;
}

export interface VerifyOptions {
  /** Treat unlisted files as a mismatch. Defaults to false. */
  strict?: boolean;
}

export interface VerifyResult {
  ok: boolean;
  /** Files hashed, including changed files and excluding missing files. */
  checked: number;
  missing: string[];
  changed: string[];
  extra: string[];
}

/** Inspect inputs and planned file operations without writing any output. */
export function planBuild(options: BuildOptions): BuildPlan;
/** Build the project synchronously and return its actual output statistics. */
export function pack(options: BuildOptions): BuildSummary;
/** Insert the supplied tags in a document, skipping existing scripts. */
export function injectTags(html: string, tags: string): string;
/** Compare a directory with its sah-manifest.json. Invalid manifests throw. */
export function verifyManifest(directory: string, options?: VerifyOptions): VerifyResult;
