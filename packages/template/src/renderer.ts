/**
 * Browser application mounting (`createApp`).
 */

import { isString, warn } from '@estjs/shared';
import { createComponent } from './component';
import { insert } from './insert';
import { createScope, disposeScope, holdMounts, releaseMounts, runWithScope } from './scope';
import type { AnyNode, AppInstance, ComponentFn, ComponentProps } from './constants';

/**
 * Mounts a root component into a selector or element and returns its unmount handle.
 * Existing target markup is cleared; use `hydrate()` to preserve server-rendered DOM.
 */
export function createApp<P extends ComponentProps = {}>(
  component: ComponentFn<P>,
  target: string | Element,
): AppInstance | undefined {
  const container = isString(target) ? document.querySelector(target) : target;
  if (!container) {
    if (__DEV__) warn(`Target element not found: ${target}`);
    return;
  }

  if (container.innerHTML) {
    if (__DEV__) {
      if (container.querySelector('[data-hk]')) {
        warn(
          'Target element contains server-rendered markup ([data-hk]); ' +
            'createApp() will discard it and render from scratch. ' +
            'Did you mean to call hydrate()?',
        );
      } else {
        warn(`Target element is not empty, it will be cleared: ${target}`);
      }
    }
    container.innerHTML = '';
  }

  const scope = createScope();
  holdMounts(scope);
  let root: AnyNode;
  try {
    runWithScope(scope, () => {
      root = createComponent(component);
      insert(container, root);
    });
  } catch (error) {
    disposeScope(scope);
    throw error;
  }

  releaseMounts(scope);

  return {
    root,
    unmount: () => {
      disposeScope(scope);
      container.textContent = '';
    },
  };
}
