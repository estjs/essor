export {
  render,
  ssr,
  createSSRComponent,
  ssrComponent,
  renderToString,
  renderToStringAsync,
} from './render';
export { renderToStream, renderToWebStream, type StreamRenderOptions } from './stream';
export { escape, resolve, unsafeHTML } from './serialize';
export type { SSRNode } from './serialize';
export { escapeHTML } from '@estjs/shared';

// SSR attribute, bind, and whole-text helpers
export {
  ssrAttr,
  ssrBind,
  ssrClass,
  ssrSelected,
  ssrStyle,
  ssrSpread,
  ssrTextContent,
  ssrTextContentValue,
  ssrTextValue,
} from './attrs';

// SSR versions of built-in components
export {
  Fragment,
  Transition,
  TransitionGroup,
  Portal,
  Suspense,
  For,
  Index,
  Show,
  lazy,
  TELEPORT_CALLSITE_ANCHOR,
  TELEPORT_BLOCK_START,
  TELEPORT_BLOCK_END,
} from './components';
export type {
  LazyComponent,
  SSRComponentProps,
  SSRForProps,
  SSRPortalProps,
  SSRShowProps,
} from './components';

// SSR rendering context (Portal teleports, etc.)
export { createSSRContext, getSSRContext, getSSRSelectValue, withSSRSelectValue } from './state';
export type { SSRContext } from './state';

// Hydration key management (re-exported for server use)
export { getHydrationKey, resetHydrationKey } from '../scope';
export { omitProps } from '@estjs/shared';
