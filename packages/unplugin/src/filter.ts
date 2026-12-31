/**
 * Fast file-path and source-content pre-filters for `unplugin-essor`.
 * Skips `node_modules`/`dist`/`public` and files containing neither JSX nor
 * valid `$`-prefixed identifiers before invoking Babel.
 */
import path from 'node:path';
import picomatch from 'picomatch';

export type FilterPattern = string | RegExp | readonly (string | RegExp)[] | null | undefined;

export const DEFAULT_EXTENSIONS = /\.[cm]?[jt]sx?$/i;
const SKIP_DIRECTORIES = /(?:^|\/)(?:node_modules|dist|public)(?:\/|$)/;

export interface CompileFilterOptions {
  include?: FilterPattern;
  exclude?: FilterPattern;
  compileDeps?: (string | RegExp)[];
  extensions?: RegExp;
  root?: string;
}

type Matcher = (id: string) => boolean;

function createPatternFilter(
  pattern: FilterPattern,
  absoluteRoot: string,
  emptyMatch: boolean,
): Matcher {
  const patterns = pattern == null ? [] : Array.isArray(pattern) ? pattern : [pattern];
  const matchers = patterns.map((entry): Matcher => {
    if (entry instanceof RegExp) {
      return (id) => {
        entry.lastIndex = 0;
        return entry.test(id);
      };
    }
    const match = picomatch(entry, { dot: true });
    return (id) => match(id) || match(id.startsWith('/') ? id : `${absoluteRoot}/${id}`);
  });
  return (id) => (matchers.length === 0 ? emptyMatch : matchers.some((match) => match(id)));
}

const ABSOLUTE_PATH_RE = /^(?:\/|[a-z]:\/)/i;

function toNormalizedAbsoluteRoot(root: string): string {
  const posix = root.replaceAll('\\', '/').replace(/\/+$/, '');
  return ABSOLUTE_PATH_RE.test(posix) ? posix : path.resolve(root).replaceAll('\\', '/');
}

export function normalizeModuleId(
  id: string,
  root = process.cwd(),
  absoluteRoot = toNormalizedAbsoluteRoot(root),
): string {
  const withoutQuery = id
    .replace(/^\0/, '')
    .replace(/[?#].*$/, '')
    .replaceAll('\\', '/');
  const candidate = ABSOLUTE_PATH_RE.test(withoutQuery)
    ? withoutQuery
    : path.resolve(absoluteRoot, withoutQuery).replaceAll('\\', '/');
  const relative = candidate.startsWith(`${absoluteRoot}/`)
    ? candidate.slice(absoluteRoot.length + 1)
    : withoutQuery;
  return relative.replace(/^\.\//, '');
}

function matchesCompileDependency(id: string, patterns: (string | RegExp)[] | undefined): boolean {
  if (!patterns?.length) return false;
  const dependency = id.includes('/node_modules/')
    ? (id.split('/node_modules/').at(-1) ?? id)
    : id.replace(/^node_modules\//, '');
  return patterns.some((pattern) => {
    if (typeof pattern === 'string') {
      return dependency === pattern || dependency.startsWith(`${pattern}/`);
    }
    pattern.lastIndex = 0;
    return pattern.test(dependency);
  });
}

export function createCompileFilter(options: CompileFilterOptions = {}) {
  const extensions = options.extensions ?? DEFAULT_EXTENSIONS;
  const root = options.root ?? process.cwd();
  const absoluteRoot = path.resolve(root).replaceAll('\\', '/');
  const include = createPatternFilter(options.include, absoluteRoot, true);
  const exclude = createPatternFilter(options.exclude, absoluteRoot, false);

  return (id: string): { id: string; dependency: boolean } | undefined => {
    const normalized = normalizeModuleId(id, root, absoluteRoot);
    extensions.lastIndex = 0;
    if (!extensions.test(normalized) || exclude(normalized)) return;

    const dependency =
      normalized.includes('/node_modules/') || normalized.startsWith('node_modules/');
    if (
      SKIP_DIRECTORIES.test(normalized) &&
      !matchesCompileDependency(normalized, options.compileDeps)
    ) {
      return;
    }
    if (
      !include(normalized) &&
      !(dependency && matchesCompileDependency(normalized, options.compileDeps))
    ) {
      return;
    }
    return { id: normalized, dependency };
  };
}

const ESSOR_WORD_RE = /\bessor\b/;

export function createSignalPrefixRegex(signalPrefix = '$'): RegExp {
  const escaped = signalPrefix.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${escaped}[A-Za-z_$]`);
}

export function needsEssorTransform(
  code: string,
  signalPrefixOrRe: string | RegExp = '$',
): boolean {
  const re =
    signalPrefixOrRe instanceof RegExp
      ? signalPrefixOrRe
      : createSignalPrefixRegex(signalPrefixOrRe);
  if (ESSOR_WORD_RE.test(code) || re.test(code)) return true;
  return code.includes('/>') || code.includes('</') || code.includes('<>');
}
