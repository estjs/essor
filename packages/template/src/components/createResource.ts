import { type Signal, batch, signal } from '@estjs/signals';
import { inject, onCleanup } from '../scope';
import { SuspenseContext } from './Suspense';
import type { SuspenseContextType } from './Suspense';

export type ResourceState = 'pending' | 'ready' | 'errored';

export interface Resource<T> {
  (): T | undefined;
  loading: Signal<boolean>;
  error: Signal<Error | null>;
  state: Signal<ResourceState>;
}

export interface ResourceActions<T> {
  mutate: (value: T) => void;
  refetch: () => Promise<void>;
}

export interface ResourceOptions<T> {
  initialValue?: T;
}

function isAbortError(error: unknown): boolean {
  return (
    !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * Create a resource for async data fetching.
 * The fetcher receives an {@link AbortSignal} that is aborted when:
 * - A new fetch is triggered (refetch / concurrent call) — cancels the stale request.
 * - The owning scope is disposed (component unmount) — cancels the in-flight request.
 *
 * Pass the signal to `fetch(url, { signal })` or any cancellable API to enable
 * real request cancellation. Ignoring it is safe — stale results are still
 * discarded via the internal `fetchId` guard.
 *
 * @param fetcher - Function that receives an AbortSignal and returns a Promise.
 * @param options - Optional configuration.
 * @returns {[Resource<T>, ResourceActions<T>]} Tuple of [resource, actions].
 */
export function createResource<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  options?: ResourceOptions<T>,
): [Resource<T>, ResourceActions<T>] {
  const value = signal<T | undefined>(options?.initialValue);
  const loading = signal<boolean>(true);
  const error = signal<Error | null>(null);
  const state = signal<ResourceState>('pending');

  let fetchId = 0;
  let controller: AbortController | null = null;
  let activeRelease: (() => void) | null = null;
  const suspenseContext = inject<SuspenseContextType | null>(SuspenseContext, null);

  const releaseSuspense = (): void => {
    if (!activeRelease) return;
    const release = activeRelease;
    activeRelease = null;
    release();
  };

  const applyReady = (result: T): void => {
    batch(() => {
      value.value = result;
      state.value = 'ready';
      loading.value = false;
      error.value = null;
    });
  };

  const applyError = (raw: unknown): void => {
    batch(() => {
      error.value = raw instanceof Error ? raw : new Error(String(raw));
      state.value = 'errored';
      loading.value = false;
    });
  };

  const doFetch = async (): Promise<void> => {
    const id = ++fetchId;

    releaseSuspense();
    controller?.abort();
    controller = new AbortController();

    batch(() => {
      loading.value = true;
      state.value = 'pending';
      error.value = null;
    });

    let promise: Promise<T>;
    try {
      promise = Promise.resolve(fetcher(controller.signal));
    } catch (error_) {
      applyError(error_);
      return;
    }

    // Single Suspense registration per fetch cycle.
    // The promise settling naturally drives Suspense back to content.
    const release = suspenseContext?.register(promise) ?? null;
    activeRelease = release;

    try {
      const result = await promise;
      if (activeRelease === release) activeRelease = null;
      // Only update if this is still the latest fetch
      if (id === fetchId) {
        applyReady(result);
      }
    } catch (error_) {
      if (activeRelease === release) activeRelease = null;
      // Stale fetch — ignore entirely
      if (id !== fetchId) return;

      // AbortError is expected during cleanup / refetch, not a real error
      if (isAbortError(error_)) {
        loading.value = false;
        return;
      }

      applyError(error_);
    }
  };

  doFetch();

  // Abort in-flight request when the owning scope is disposed (component unmount)
  onCleanup(() => {
    fetchId++;
    releaseSuspense();
    controller?.abort();
    controller = null;
  });

  const resource = (() => value.value) as Resource<T>;
  resource.loading = loading;
  resource.error = error;
  resource.state = state;

  const actions: ResourceActions<T> = {
    mutate: (newValue: T) => {
      fetchId++;
      releaseSuspense();
      controller?.abort();
      controller = null;
      applyReady(newValue);
    },
    refetch: () => doFetch(),
  };

  return [resource, actions];
}
