export { template, memoEffect, next, child, nthChild } from './dom';
export { insert } from './insert';
export { insertText } from './text';

export { createComponent } from './component';
export { createApp } from './renderer';

export {
  onMount,
  onDestroy,
  provide,
  inject,
  getHydrationKey,
  resetHydrationKey,
  withHydrationPrefix,
  type InjectionKey,
} from './scope';

export { bindElement, type BindModifiers } from './binding';

export { delegateEvents, clearDelegatedEvents, addEventListener, addEvent } from './events';

export { patchClass, patchStyle, setStyle, patchAttr } from './patch';

export { omitProps } from '@estjs/shared';

export {
  hydrate,
  getRenderedElement,
  patchClassHydrate,
  patchAttrHydrate,
  patchStyleHydrate,
  getNextMarker,
} from './hydration';

export { Fragment, isFragment } from './components/Fragment';
export { Portal, isPortal } from './components/Portal';
export { Suspense, isSuspense } from './components/Suspense';
export {
  createResource,
  type Resource,
  type ResourceActions,
  type ResourceState,
  type ResourceOptions,
} from './components/createResource';
export { defineAsyncComponent, type AsyncComponentOptions } from './components/AsyncComponent';
export { For, isFor, type ForProps } from './components/For';
export { Index, isIndex, type IndexProps } from './components/Index';
export { Show, isShow, type ShowProps } from './components/Show';
export { Transition, isTransition, type TransitionProps } from './components/Transition';
export {
  TransitionGroup,
  isTransitionGroup,
  type TransitionGroupProps,
} from './components/TransitionGroup';

export type { AnyNode, ComponentFn, ComponentProps, AppInstance } from './constants';
