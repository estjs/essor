import type { Computed, Signal } from '@estjs/signals';

export const REF_KEY = 'ref';
export const KEY_PROP = 'key' as const;

export { SPREAD_NAME } from '@estjs/shared';

export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
export const XLINK_NAMESPACE = 'http://www.w3.org/2000/xlink';
export const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';

// Teleport / Portal SSR markers shared by server renderer and client hydration.
export const TELEPORT_ANCHOR_DATA = 'teleport-anchor' as const;
export const TELEPORT_START_DATA = 'teleport-start' as const;
export const TELEPORT_END_DATA = 'teleport-end' as const;
export const TELEPORT_CALLSITE_ANCHOR = `<!--${TELEPORT_ANCHOR_DATA}-->` as const;
export const TELEPORT_BLOCK_START = `<!--${TELEPORT_START_DATA}-->` as const;
export const TELEPORT_BLOCK_END = `<!--${TELEPORT_END_DATA}-->` as const;

export const FRAGMENT_COMPONENT = Symbol(__DEV__ ? 'Fragment Component' : '');
export const PORTAL_COMPONENT = Symbol(__DEV__ ? 'Portal Component' : '');
export const SUSPENSE_COMPONENT = Symbol(__DEV__ ? 'Suspense Component' : '');
export const FOR_COMPONENT = Symbol(__DEV__ ? 'For Component' : '');
export const INDEX_COMPONENT = Symbol(__DEV__ ? 'Index Component' : '');
export const SHOW_COMPONENT = Symbol(__DEV__ ? 'Show Component' : '');
export const TRANSITION_COMPONENT = Symbol(__DEV__ ? 'Transition Component' : '');
export const TRANSITION_GROUP_COMPONENT = Symbol(__DEV__ ? 'TransitionGroup Component' : '');

export type AnyNode =
  | Node
  | Element
  | string
  | number
  | boolean
  | null
  | undefined
  | AnyNode[]
  | (() => AnyNode)
  | Signal<AnyNode>
  | Computed<AnyNode>;

export type ComponentProps = Record<string, unknown>;
export type ComponentFn<P = ComponentProps> = (props: P) => AnyNode;

/** A mounted application instance returned by createApp() and hydrate(). */
export interface AppInstance {
  /** The root value produced by mounting the app component. */
  root: AnyNode;
  /** Tear down the application: dispose scopes and clear mounted DOM nodes. */
  unmount: () => void;
}
