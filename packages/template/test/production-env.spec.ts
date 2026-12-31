import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { For } from '../src/components/For';
import { normalizeNode } from '../src/dom';
import {
  createScope,
  disposeScope,
  onCleanup,
  onDestroy,
  onMount,
  runWithScope,
} from '../src/scope';
import { createApp } from '../src/renderer';

describe('production environment behavior', () => {
  beforeEach(() => {
    vi.stubGlobal('__DEV__', false);
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('stringifies plain object children without a development warning', () => {
    const warning = vi.mocked(console.warn);
    const node = normalizeNode({ toString: () => 'plain value' });

    expect(node.textContent).toBe('plain value');
    expect(warning).not.toHaveBeenCalled();
  });

  it('silently ignores a missing app target and clears existing target content', () => {
    const warning = vi.mocked(console.warn);
    const missing = createApp(() => document.createTextNode('unreachable'), '#missing-app');
    expect(missing).toBeUndefined();

    const root = document.createElement('div');
    root.innerHTML = '<p>old content</p>';
    document.body.append(root);
    const app = createApp(() => document.createTextNode('fresh content'), root);

    expect(root.textContent).toBe('fresh content');
    expect(warning).not.toHaveBeenCalled();
    app?.unmount();
  });

  it('ignores lifecycle registrations made outside a scope', () => {
    const warning = vi.mocked(console.warn);
    const hook = vi.fn();

    onMount(hook);
    onDestroy(hook);

    expect(hook).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });

  it('continues production disposal after destroy and cleanup hooks throw', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const scope = createScope(null);
    const destroyed = vi.fn(() => {
      throw new Error('destroy failed');
    });
    const cleaned = vi.fn(() => {
      throw new Error('cleanup failed');
    });

    runWithScope(scope, () => {
      onDestroy(destroyed);
      onCleanup(cleaned);
    });

    expect(() => disposeScope(scope)).not.toThrow();
    expect(destroyed).toHaveBeenCalledOnce();
    expect(cleaned).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
  });

  it('renders duplicate keyed rows without development-only duplicate diagnostics', () => {
    const warning = vi.mocked(console.warn);
    const root = document.createElement('div');
    document.body.append(root);
    const app = createApp(
      () =>
        For({
          each: ['first', 'second'],
          key: () => 'same-key',
          children: (value) => document.createTextNode(value()),
        }),
      root,
    );

    expect(root.textContent).toBe('firstsecond');
    expect(warning).not.toHaveBeenCalled();
    app?.unmount();
  });
});
