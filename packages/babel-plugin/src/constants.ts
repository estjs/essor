/**
 * Compiler constants shared across parsing, transforms, and codegen.
 */

export const DEFAULT_SIGNAL_PREFIX = '$';

/** Runtime builtins available in every mode (client, server, hydrate). */
export const UNIVERSAL_BUILTINS: ReadonlySet<string> = new Set([
  'For',
  'Fragment',
  'Index',
  'Portal',
  'Show',
  'Suspense',
  'Transition',
  'TransitionGroup',
]);

export const RUNTIME_IDENTIFIER = {
  HMR_COMPONENT: '__$createHMRComponent$__',
  COMPONENT_PROPS: '__props',
} as const;

export const TRANSFORM_PROPERTY_NAME = '__props';

export const TAG_NAMES = {
  STYLE: 'style',
  SCRIPT: 'script',
  TEXTAREA: 'textarea',
} as const;

export const WHITESPACE = {
  NEWLINE: '\n',
  EMPTY: '',
} as const;
