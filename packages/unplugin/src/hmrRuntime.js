import { createComponent, onDestroy, signal } from 'essor';

const isFunction = (value) => typeof value === 'function';
const ESSOR_HMR = 'essor-hmr';
const componentRegistry = new Map();

function cleanupInstance(hmrId, info, mount) {
  info.mounts.delete(mount);
  if (info.mounts.size === 0 && !info.updated && componentRegistry.get(hmrId) === info) {
    componentRegistry.delete(hmrId);
  }
}

function invalidateOrReload(hot) {
  if (isFunction(hot?.invalidate)) {
    try {
      hot.invalidate();
      return;
    } catch {}
  }
  try {
    if (typeof location !== 'undefined' && isFunction(location.reload)) location.reload();
  } catch {}
}

export function createHMRComponent(componentFn, props) {
  const { __hmrId: hmrId, __signature: signature } = componentFn;

  if (arguments.length < 2) {
    return function HMRRoot(rootProps) {
      return createHMRComponent(componentFn, rootProps ?? {});
    };
  }
  if (!hmrId) return createComponent(componentFn, props);

  let info = componentRegistry.get(hmrId);
  if (!info) {
    info = { component: componentFn, signature, mounts: new Set(), updated: false };
    componentRegistry.set(hmrId, info);
  } else if (info.mounts.size === 0 && !info.updated) {
    info.signature = signature;
    info.component = componentFn;
  }

  const mount = {
    props,
    version: signal(0),
    disposed: false,
    swapping: false,
  };

  function HMRBoundary(nextProps) {
    onDestroy(() => {
      if (mount.swapping || mount.disposed) return;
      mount.disposed = true;
      cleanupInstance(hmrId, info, mount);
    });
    return info.component.call(this, nextProps);
  }

  info.mounts.add(mount);

  return () => {
    void mount.version.value;
    return createComponent(HMRBoundary, mount.props);
  };
}

function swapMount(mount) {
  if (mount.disposed) return false;
  mount.swapping = true;
  try {
    mount.version.value++;
    return true;
  } finally {
    mount.swapping = false;
  }
}

function shouldUpdate(oldInfo, newComponentFn, newSignature) {
  return !oldInfo || oldInfo.component !== newComponentFn || oldInfo.signature !== newSignature;
}

function isHMRComponent(value) {
  return value && isFunction(value) && value.__hmrId;
}

function emitHmrEvent(detail) {
  if (typeof CustomEvent !== 'undefined' && typeof dispatchEvent !== 'undefined') {
    dispatchEvent(new CustomEvent('essor:hmr-update', { detail }));
  }
}

export function applyUpdate(registry) {
  if (!Array.isArray(registry) || registry.length === 0) return false;

  let needsReload = false;
  const updatedIds = [];

  for (const entry of registry) {
    if (!isHMRComponent(entry)) continue;
    const { __hmrId: hmrId, __signature: signature } = entry;
    const info = componentRegistry.get(hmrId);

    if (!info) {
      componentRegistry.set(hmrId, {
        component: entry,
        signature,
        mounts: new Set(),
        updated: true,
      });
      continue;
    }
    if (!shouldUpdate(info, entry, signature)) continue;

    info.signature = signature;
    info.component = entry;
    info.updated = true;
    updatedIds.push(hmrId);

    for (const mount of [...info.mounts]) {
      try {
        swapMount(mount);
      } catch (error) {
        console.error(`[Essor HMR] Failed to update ${hmrId}:`, error);
        cleanupInstance(hmrId, info, mount);
        needsReload = true;
      }
    }
  }

  if (updatedIds.length > 0) emitHmrEvent({ updatedIds });
  return needsReload;
}

function extractHMRComponents(mod) {
  if (!mod) return [];
  if (Array.isArray(mod.__$registry$__)) return mod.__$registry$__;
  const components = [];
  for (const key of Object.keys(mod)) {
    if (isHMRComponent(mod[key])) components.push(mod[key]);
  }
  return components;
}

export function hmrAccept(bundlerType, hot, registry) {
  if (!hot || !registry) return false;

  if (bundlerType === 'vite') {
    hot.data ??= {};
    const isUpdate = !!hot.data[ESSOR_HMR];
    hot.data[ESSOR_HMR] = registry;
    if (isUpdate && applyUpdate(registry)) invalidateOrReload(hot);
    return true;
  }

  if (isFunction(hot.accept)) {
    if (bundlerType === 'webpack' || bundlerType === 'webpack5' || bundlerType === 'rspack') {
      hot.accept();
    } else {
      try {
        hot.accept((newModule) => {
          if (!newModule) {
            invalidateOrReload(hot);
            return;
          }
          const newRegistry = extractHMRComponents(newModule);
          if (newRegistry.length > 0 && applyUpdate(newRegistry)) invalidateOrReload(hot);
        });
        return true;
      } catch {
        try {
          hot.accept();
        } catch (error_) {
          console.warn('[Essor HMR] Failed to setup hot.accept:', error_);
        }
      }
    }
  }

  if (hot.data?.[ESSOR_HMR] && applyUpdate(registry)) invalidateOrReload(hot);
  if (isFunction(hot.dispose)) {
    hot.dispose((data) => {
      data[ESSOR_HMR] = registry;
    });
  }
  return true;
}
