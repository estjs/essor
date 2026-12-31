import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@estjs/signals';
import { Portal, isPortal } from '../../src/components/Portal';
import { createComponent } from '../../src/component';
import { insert } from '../../src/insert';
import { holdMounts, onCleanup, onMount, releaseMounts, triggerMountHooks } from '../../src/scope';
import { getRenderedElement, hydrate } from '../../src/hydration';
import { beginHydration, endHydration } from '../../src/hydration/hydrate';
import { consumeTeleportAnchor, consumeTeleportBlock } from '../../src/hydration/portal';
import { isHydrating } from '../../src/hydration/state';
import {
  cleanupContext,
  createContext,
  popContextStack,
  pushContextStack,
  resetEnvironment,
} from '../test-utils';

function flushMount(scope: any): void {
  scope.onMount?.forEach((cb: () => void) => cb());
  scope.children?.forEach((c: any) => flushMount(c));
}

describe('portal', () => {
  let portalTarget: HTMLElement;
  let altTarget: HTMLElement;

  beforeEach(() => {
    resetEnvironment();
    portalTarget = document.createElement('div');
    portalTarget.id = 'portal-target';
    document.body.appendChild(portalTarget);

    altTarget = document.createElement('div');
    altTarget.id = 'alt-target';
    document.body.appendChild(altTarget);
  });

  afterEach(() => {
    portalTarget.remove();
    altTarget.remove();
  });

  // Static target

  it('does not mount into its target while an ancestor holds mount hooks', () => {
    const owner = createContext(null);
    const child = document.createElement('span');
    const placeholderHost = document.createElement('div');
    document.body.appendChild(placeholderHost);

    pushContextStack(owner);
    holdMounts(owner);
    insert(placeholderHost, Portal({ target: portalTarget, children: child }));
    popContextStack();

    triggerMountHooks(owner);
    expect(portalTarget.contains(child)).toBe(false);

    releaseMounts(owner);
    expect(portalTarget.contains(child)).toBe(true);

    cleanupContext(owner);
    placeholderHost.remove();
  });

  describe('static target', () => {
    it('renders children into Element target', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);
      Portal({ target: portalTarget, children: document.createElement('div') });
      flushMount(ctx);
      expect(portalTarget.querySelectorAll('div')).toHaveLength(1);
      popContextStack();
    });

    it('renders children into selector string target', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);
      Portal({ target: '#portal-target', children: document.createTextNode('content') });
      flushMount(ctx);
      expect(portalTarget.textContent).toBe('content');
      popContextStack();
    });

    it('warns and skips mount when target is missing', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ctx = createContext(null);
      pushContextStack(ctx);
      const node = Portal({
        target: '#non-existent',
        children: document.createElement('div'),
      });
      insert(document.body, node);
      flushMount(ctx);
      await Promise.resolve();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('[Portal] Target element not found: #non-existent'),
      );
      warnSpy.mockRestore();
      popContextStack();
    });

    it('returns a Reactive Child thunk for insert()', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);
      const node = Portal({ target: document.body });
      popContextStack();
      expect(typeof node).toBe('function');
      expect(isPortal(Portal)).toBe(true);
      expect(isPortal(document.createElement('div'))).toBe(false);
      expect(isPortal(null)).toBe(false);
    });
  });

  // disabled prop

  describe('disabled prop', () => {
    it('renders inline at placeholder location when disabled=true', () => {
      const host = document.createElement('section');
      document.body.appendChild(host);

      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('span');
      child.textContent = 'inline';
      insert(
        host,
        Portal({
          target: portalTarget,
          disabled: true,
          children: child,
        }),
      );
      flushMount(ctx);

      expect(portalTarget.innerHTML).toBe('');
      expect(host.contains(child)).toBe(true);

      popContextStack();
    });

    it('toggling disabled re-mounts between inline and target', () => {
      const host = document.createElement('section');
      document.body.appendChild(host);

      const $disabled = signal(false);

      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('b');
      child.textContent = 'switch';
      insert(
        host,
        Portal({
          target: portalTarget,
          disabled: () => $disabled.value,
          children: child,
        }),
      );
      flushMount(ctx);

      expect(portalTarget.contains(child)).toBe(true);
      expect(host.contains(child)).toBe(false);

      $disabled.value = true;
      expect(portalTarget.contains(child)).toBe(false);
      expect(host.contains(child)).toBe(true);

      $disabled.value = false;
      expect(portalTarget.contains(child)).toBe(true);
      expect(host.contains(child)).toBe(false);

      popContextStack();
    });
  });

  // Reactive target

  describe('reactive target', () => {
    it('changing target getter re-mounts to the new element', () => {
      const $useAlt = signal(false);

      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('em');
      child.textContent = 'move';
      Portal({
        target: () => ($useAlt.value ? altTarget : portalTarget),
        children: child,
      });
      flushMount(ctx);

      expect(portalTarget.contains(child)).toBe(true);
      expect(altTarget.contains(child)).toBe(false);

      $useAlt.value = true;

      expect(portalTarget.children).toHaveLength(0);
      expect(altTarget.contains(child)).toBe(true);

      popContextStack();
    });

    it('handles target getter returning null gracefully', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const $target = signal<string | null>('#portal-target');

      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('span');
      child.textContent = 'nullable';
      insert(
        document.body,
        Portal({
          target: () => $target.value,
          children: child,
        }),
      );
      flushMount(ctx);

      expect(portalTarget.contains(child)).toBe(true);

      // Target becomes null — should unmount and warn
      $target.value = null;
      expect(portalTarget.contains(child)).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('[Portal] Target element not found'),
      );

      // Restore target — should re-mount
      $target.value = '#portal-target';
      expect(portalTarget.contains(child)).toBe(true);

      warnSpy.mockRestore();
      popContextStack();
    });
  });

  // Children & cleanup

  describe('children & cleanup', () => {
    it('updates children reactively', () => {
      const $msg = signal('a');

      const ctx = createContext(null);
      pushContextStack(ctx);
      Portal({
        target: portalTarget,
        children: (() => document.createTextNode($msg.value)) as any,
      });
      flushMount(ctx);

      expect(portalTarget.textContent).toBe('a');

      $msg.value = 'b';
      expect(portalTarget.textContent).toBe('b');

      popContextStack();
    });

    it('removes mounted children when the owning scope is disposed', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);
      Portal({
        target: portalTarget,
        children: document.createTextNode('cleanup-me'),
      });
      flushMount(ctx);
      expect(portalTarget.textContent).toBe('cleanup-me');

      cleanupContext(ctx);

      expect(portalTarget.textContent).toBe('');
      popContextStack();
    });

    it('does not mount from a deferred target lookup after scope disposal', async () => {
      const missingTarget = document.createElement('div');
      missingTarget.id = 'late-target';

      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('span');
      child.textContent = 'stale';
      insert(
        document.body,
        Portal({
          target: '#late-target',
          children: child,
        }),
      );

      flushMount(ctx);
      cleanupContext(ctx);
      document.body.appendChild(missingTarget);
      await Promise.resolve();

      expect(missingTarget.textContent).toBe('');
      expect(child.parentNode).toBe(null);

      missingTarget.remove();
      popContextStack();
    });
  });

  // Rapid toggling (stress test)

  describe('rapid toggling', () => {
    it('survives rapid disabled toggling without leaking DOM nodes', () => {
      const host = document.createElement('section');
      document.body.appendChild(host);

      const $disabled = signal(false);

      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('span');
      child.textContent = 'rapid';
      insert(
        host,
        Portal({
          target: portalTarget,
          disabled: () => $disabled.value,
          children: child,
        }),
      );
      flushMount(ctx);

      // Rapidly toggle 20 times
      for (let i = 0; i < 20; i++) {
        $disabled.value = !$disabled.value;
      }

      // After even number of toggles, should be back in portal target
      expect(portalTarget.contains(child)).toBe(true);
      expect(host.contains(child)).toBe(false);

      // No duplicate nodes should exist
      expect(document.querySelectorAll('span').length).toBe(1);

      popContextStack();
    });

    it('survives rapid target switching without leaking DOM nodes', () => {
      const $useAlt = signal(false);

      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('em');
      child.textContent = 'switch-rapid';
      Portal({
        target: () => ($useAlt.value ? '#alt-target' : '#portal-target'),
        children: child,
      });
      flushMount(ctx);

      // Rapidly switch 20 times
      for (let i = 0; i < 20; i++) {
        $useAlt.value = !$useAlt.value;
      }

      // After even number of toggles, back to portal target
      expect(portalTarget.contains(child)).toBe(true);
      expect(altTarget.contains(child)).toBe(false);

      // No duplicate nodes
      expect(document.querySelectorAll('em').length).toBe(1);

      popContextStack();
    });
  });

  // Multiple concurrent portals

  describe('multiple concurrent portals', () => {
    it('two Portals to different targets coexist independently', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);

      const child1 = document.createElement('div');
      child1.textContent = 'first';
      const child2 = document.createElement('div');
      child2.textContent = 'second';

      Portal({ target: portalTarget, children: child1 });
      Portal({ target: altTarget, children: child2 });
      flushMount(ctx);

      expect(portalTarget.contains(child1)).toBe(true);
      expect(altTarget.contains(child2)).toBe(true);
      expect(portalTarget.contains(child2)).toBe(false);
      expect(altTarget.contains(child1)).toBe(false);

      popContextStack();
    });

    it('two Portals to the same target append in order', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);

      const child1 = document.createElement('span');
      child1.textContent = 'first';
      const child2 = document.createElement('span');
      child2.textContent = 'second';

      Portal({ target: portalTarget, children: child1 });
      Portal({ target: portalTarget, children: child2 });
      flushMount(ctx);

      const spans = portalTarget.querySelectorAll('span');
      expect(spans).toHaveLength(2);
      expect(spans[0].textContent).toBe('first');
      expect(spans[1].textContent).toBe('second');

      popContextStack();
    });
  });

  // Edge cases

  describe('edge cases', () => {
    it('returns empty thunk without effects when children is null', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);
      const node = Portal({ target: portalTarget, children: null as any });
      flushMount(ctx);
      expect(typeof node).toBe('function');
      expect((node as () => unknown)()).toEqual([]);
      expect(portalTarget.innerHTML).toBe('');
      popContextStack();
    });

    it('keeps disabled children unmounted until inserted', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('i');
      const portal = Portal({
        target: portalTarget,
        disabled: true,
        children: child,
      });

      flushMount(ctx);
      expect(child.parentNode).toBe(null);

      const host = document.createElement('section');
      document.body.appendChild(host);
      insert(host, portal);
      expect(host.contains(child)).toBe(true);
      host.remove();
      popContextStack();
    });

    it('does not mount a deferred target after scope disposal', async () => {
      const lateTarget = document.createElement('div');
      lateTarget.id = 'removed-placeholder-target';
      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('span');
      insert(
        document.body,
        Portal({
          target: '#removed-placeholder-target',
          children: child,
        }),
      );

      flushMount(ctx);
      cleanupContext(ctx);
      document.body.appendChild(lateTarget);
      await Promise.resolve();

      expect(lateTarget.contains(child)).toBe(false);
      lateTarget.remove();
      popContextStack();
    });

    it('disabled=true defers inline DOM attachment until insert()', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);
      const child = document.createElement('i');
      child.textContent = 'late';
      const portal = Portal({
        target: portalTarget,
        disabled: true,
        children: child,
      });
      expect(child.parentNode).toBe(null);

      const host = document.createElement('section');
      document.body.appendChild(host);
      insert(host, portal);
      flushMount(ctx);

      expect(host.contains(child)).toBe(true);
      host.remove();
      popContextStack();
    });

    it('isPortal returns false for non-portal values', () => {
      expect(isPortal(undefined)).toBe(false);
      expect(isPortal(0)).toBe(false);
      expect(isPortal('')).toBe(false);
      expect(isPortal({})).toBe(false);
      expect(isPortal(document.createComment('not-portal'))).toBe(false);
    });

    it('portal function itself is marked with PORTAL_COMPONENT', () => {
      expect(isPortal(Portal)).toBe(true);
    });

    it('handles children as array of nodes', () => {
      const ctx = createContext(null);
      pushContextStack(ctx);
      const children = [document.createElement('span'), document.createElement('em')];
      children[0].textContent = 'a';
      children[1].textContent = 'b';
      Portal({ target: portalTarget, children: children as any });
      flushMount(ctx);

      expect(portalTarget.querySelectorAll('span')).toHaveLength(1);
      expect(portalTarget.querySelectorAll('em')).toHaveLength(1);
      expect(portalTarget.textContent).toBe('ab');

      popContextStack();
    });

    it('reactively evaluates getter children without freezing at setup time', () => {
      const $label = signal('before');
      const ctx = createContext(null);
      pushContextStack(ctx);

      const props = {
        target: portalTarget,
        get children() {
          const span = document.createElement('span');
          span.textContent = $label.value;
          return span;
        },
      };
      Portal(props);
      flushMount(ctx);
      expect(portalTarget.textContent).toBe('before');

      $label.value = 'after';
      expect(portalTarget.textContent).toBe('after');

      cleanupContext(ctx);
      popContextStack();
    });
  });
});

function withHydration<T>(html: string, fn: () => T): T {
  document.body.innerHTML = html;
  beginHydration(document.body);
  try {
    return fn();
  } finally {
    endHydration();
  }
}

function ssrBlocks(...contents: string[]): string {
  return contents.map((c) => `<!--teleport-start-->${c}<!--teleport-end-->`).join('');
}

describe('portal — hydration', () => {
  beforeEach(() => {
    resetEnvironment();
  });

  afterEach(() => {
    endHydration();
  });

  // Anchor scanning

  describe('anchor scanning', () => {
    it('classifies call-site anchors and target blocks separately', () => {
      withHydration(
        `<section><!--teleport-anchor--></section>` +
          `<div id="modal">${ssrBlocks('<p>A</p>')}</div>`,
        () => {
          const anchor = consumeTeleportAnchor();
          expect(anchor).not.toBeNull();
          expect((anchor as Comment).data).toBe('teleport-anchor');

          const modal = document.querySelector('#modal') as Element;
          const block = consumeTeleportBlock(modal);
          expect(block).not.toBeNull();
          expect(block!.nodes).toHaveLength(1);
          expect((block!.nodes[0] as Element).outerHTML).toBe('<p>A</p>');
        },
      );
    });

    it('keeps multiple Portals to the same target independently delimited', () => {
      withHydration(
        `<!--teleport-anchor--><!--teleport-anchor-->` +
          `<div id="root">${ssrBlocks('<i>1</i>', '<i>2</i>')}</div>`,
        () => {
          expect(consumeTeleportAnchor()).not.toBeNull();
          expect(consumeTeleportAnchor()).not.toBeNull();
          expect(consumeTeleportAnchor()).toBeNull();

          const root = document.querySelector('#root') as Element;
          const b1 = consumeTeleportBlock(root);
          const b2 = consumeTeleportBlock(root);
          expect((b1!.nodes[0] as Element).outerHTML).toBe('<i>1</i>');
          expect((b2!.nodes[0] as Element).outerHTML).toBe('<i>2</i>');
          expect(consumeTeleportBlock(root)).toBeNull();
        },
      );
    });

    it('empty Portal is unambiguous (anchor vs empty block)', () => {
      withHydration(`<!--teleport-anchor--><div id="t">${ssrBlocks('')}</div>`, () => {
        expect(consumeTeleportAnchor()).not.toBeNull();
        expect(consumeTeleportAnchor()).toBeNull();

        const t = document.querySelector('#t') as Element;
        const block = consumeTeleportBlock(t);
        expect(block).not.toBeNull();
        expect(block!.nodes).toHaveLength(0);
      });
    });

    it('handles nested Portal anchor inside an outer block', () => {
      withHydration(
        `<!--teleport-anchor-->` +
          `<div id="outer"><!--teleport-start--><div><!--teleport-anchor--></div><!--teleport-end--></div>` +
          `<div id="inner">${ssrBlocks('<span>i</span>')}</div>`,
        () => {
          expect(consumeTeleportAnchor()).not.toBeNull();
          expect(consumeTeleportAnchor()).not.toBeNull();
          expect(consumeTeleportAnchor()).toBeNull();

          const outer = document.querySelector('#outer') as Element;
          const inner = document.querySelector('#inner') as Element;
          const outerBlock = consumeTeleportBlock(outer);
          const innerBlock = consumeTeleportBlock(inner);
          expect(outerBlock).not.toBeNull();
          expect(outerBlock!.nodes).toHaveLength(1);
          expect((innerBlock!.nodes[0] as Element).outerHTML).toBe('<span>i</span>');
        },
      );
    });

    it('clears anchor queues on endHydration', () => {
      document.body.innerHTML = `<!--teleport-anchor-->`;
      beginHydration(document.body);
      expect(consumeTeleportAnchor()).not.toBeNull();
      endHydration();
      document.body.innerHTML = `<!--teleport-anchor-->`;
      expect(consumeTeleportAnchor()).toBeNull();
    });

    it('returns null for malformed blocks missing teleport-end', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      withHydration(`<div id="t"><!--teleport-start--><p>orphaned</p></div>`, () => {
        const t = document.querySelector('#t') as Element;
        const block = consumeTeleportBlock(t);
        expect(block).toBeNull();
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('orphaned <!--teleport-start-->'),
        );
      });
      warnSpy.mockRestore();
    });

    it('handles multiple blocks with varying content sizes', () => {
      const html =
        `<!--teleport-anchor--><!--teleport-anchor--><!--teleport-anchor-->` +
        `<div id="t">${ssrBlocks(
          '<span>one</span>',
          '<span>two</span><span>three</span>',
          '',
        )}</div>`;

      withHydration(html, () => {
        // Consume all three anchors
        expect(consumeTeleportAnchor()).not.toBeNull();
        expect(consumeTeleportAnchor()).not.toBeNull();
        expect(consumeTeleportAnchor()).not.toBeNull();
        expect(consumeTeleportAnchor()).toBeNull();

        const t = document.querySelector('#t') as Element;
        const b1 = consumeTeleportBlock(t);
        const b2 = consumeTeleportBlock(t);
        const b3 = consumeTeleportBlock(t);

        expect(b1!.nodes).toHaveLength(1);
        expect(b2!.nodes).toHaveLength(2);
        expect(b3!.nodes).toHaveLength(0);
        expect(consumeTeleportBlock(t)).toBeNull();
      });
    });
  });

  // Portal hydrate path

  describe('portal hydrate path', () => {
    it('adopts the SSR target block and keeps existing content', () => {
      withHydration(
        `<section id="origin"><!--teleport-anchor--></section>` +
          `<div id="t">${ssrBlocks('<p>existing</p>')}</div>`,
        () => {
          const ctx = createContext(null);
          pushContextStack(ctx);
          const portal = Portal({
            target: '#t',
            children: document.createElement('p'),
          });
          popContextStack();

          expect(typeof portal).toBe('function');

          const t = document.querySelector('#t')!;
          const paragraphs = t.querySelectorAll('p');
          expect(paragraphs).toHaveLength(1);
          expect(paragraphs[0].textContent).toBe('existing');

          cleanupContext(ctx);
        },
      );
    });

    it('multi-Portal pairs target blocks by document order', () => {
      withHydration(
        `<section id="origin"><!--teleport-anchor--><!--teleport-anchor--></section>` +
          `<div id="t">${ssrBlocks('<i>A</i>', '<i>B</i>')}</div>`,
        () => {
          const ctx = createContext(null);
          pushContextStack(ctx);
          Portal({ target: '#t', children: document.createElement('i') });
          Portal({ target: '#t', children: document.createElement('i') });
          popContextStack();

          const items = (document.querySelector('#t') as Element).querySelectorAll('i');
          expect(Array.from(items).map((el) => el.textContent)).toEqual(['A', 'B']);
          cleanupContext(ctx);
        },
      );
    });

    it('falls back to CSR mount when no anchor is present (mismatch)', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      withHydration(`<div id="t"></div>`, () => {
        const ctx = createContext(null);
        pushContextStack(ctx);
        const child = document.createElement('span');
        child.textContent = 'csr';
        Portal({ target: '#t', children: child });
        ctx.onMount?.forEach((cb) => cb());
        popContextStack();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('hydration mismatch: no <!--teleport-start-->'),
        );
        expect((document.querySelector('#t') as Element).contains(child)).toBe(true);

        cleanupContext(ctx);
      });
      warnSpy.mockRestore();
    });

    it('disabled portals do not consume anchors during hydration', () => {
      withHydration(
        `<section id="origin"><!--teleport-anchor--></section>` +
          `<div id="t">${ssrBlocks('<b>kept</b>')}</div>`,
        () => {
          const ctx = createContext(null);
          pushContextStack(ctx);

          Portal({
            target: '#t',
            disabled: true,
            children: document.createTextNode('inline'),
          });

          Portal({
            target: '#t',
            children: document.createElement('b'),
          });

          expect(document.querySelector('#t b')?.textContent).toBe('kept');

          popContextStack();
          cleanupContext(ctx);
        },
      );
    });

    it('warns when target is not found during hydration', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      withHydration(`<section><!--teleport-anchor--></section>`, () => {
        const ctx = createContext(null);
        pushContextStack(ctx);
        const portal = Portal({
          target: '#nonexistent',
          children: document.createElement('div'),
        });
        popContextStack();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('hydration mismatch: target not found'),
        );
        expect(typeof portal).toBe('function');

        cleanupContext(ctx);
      });
      warnSpy.mockRestore();
    });

    it('warns when target has no teleport-start block', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      withHydration(
        `<section><!--teleport-anchor--></section>` +
          `<div id="t"><!-- no teleport blocks here --></div>`,
        () => {
          const ctx = createContext(null);
          pushContextStack(ctx);
          const portal = Portal({
            target: '#t',
            children: document.createElement('div'),
          });
          popContextStack();

          expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('hydration mismatch: no <!--teleport-start-->'),
          );
          expect(typeof portal).toBe('function');

          cleanupContext(ctx);
        },
      );
      warnSpy.mockRestore();
    });
  });

  // HYD-01: hydrated Portal ownership
  //
  // A hydrated Portal must have a real owner — scope, reactive effect and
  // cleanup — not just claim the SSR markers and bail. Unmount must remove
  // the teleported DOM; reactive `target`/`disabled` changes must re-mount.

  describe('hyd-01: hydrated Portal ownership', () => {
    function ssrBlock(content: string): string {
      return `<!--teleport-start-->${content}<!--teleport-end-->`;
    }

    /** Run `fn` inside a scope with hydration active; returns the scope. */
    function hydratePortal(html: string, fn: () => void) {
      document.body.innerHTML = html;
      beginHydration(document.body);
      const ctx = createContext(null);
      pushContextStack(ctx);
      try {
        fn();
        // Flush onMount hooks the way createApp would.
        ctx.onMount?.forEach((cb) => cb());
      } finally {
        popContextStack();
        endHydration();
      }
      return ctx;
    }

    it('discards an adopted SSR block when the client Portal has no children', () => {
      hydratePortal(
        `<section><!--teleport-anchor--></section><div id="t">${ssrBlock('<p>stale</p>')}</div>`,
        () => {
          const portal = Portal({ target: '#t', children: null as any });
          expect(typeof portal).toBe('function');
        },
      );

      const target = document.querySelector('#t')!;
      expect(target.textContent).toBe('');
      expect(target.innerHTML).not.toContain('teleport-');
    });

    it('adopts SSR children in place (no duplication) and keeps them after mount', () => {
      const child = document.createElement('p');
      child.textContent = 'modal';

      hydratePortal(
        `<section><!--teleport-anchor--></section><div id="t">${ssrBlock('<p>modal</p>')}</div>`,
        () => {
          Portal({ target: '#t', children: child });
        },
      );

      const t = document.querySelector('#t')!;
      expect(t.querySelectorAll('p')).toHaveLength(1);
    });

    it('removes the teleported DOM when the owning scope is disposed (no leak)', () => {
      const child = document.createElement('p');
      child.textContent = 'modal';

      const ctx = hydratePortal(
        `<section><!--teleport-anchor--></section><div id="t">${ssrBlock('<p>modal</p>')}</div>`,
        () => {
          Portal({ target: '#t', children: child });
        },
      );

      const t = document.querySelector('#t')!;
      expect(t.querySelectorAll('p')).toHaveLength(1);

      // Unmount — before the fix, the adopted SSR children stayed forever.
      cleanupContext(ctx);

      expect(t.querySelectorAll('p')).toHaveLength(0);
      // The SSR block markers are cleaned up too.
      expect(t.innerHTML).not.toContain('teleport-start');
      expect(t.innerHTML).not.toContain('teleport-end');
    });

    it('reacts to a target change after hydration', () => {
      const child = document.createElement('p');
      child.textContent = 'movable';
      const target = signal('#t1');

      const ctx = hydratePortal(
        `<section><!--teleport-anchor--></section>` +
          `<div id="t1">${ssrBlock('<p>movable</p>')}</div><div id="t2"></div>`,
        () => {
          Portal({ target: () => target.value, children: child });
        },
      );

      expect(document.querySelector('#t1 p')).not.toBeNull();
      expect(document.querySelector('#t2 p')).toBeNull();

      // Reactive target change — before the fix this was silently ignored.
      target.value = '#t2';

      expect(document.querySelector('#t1 p')).toBeNull();
      expect(document.querySelector('#t2 p')).not.toBeNull();

      cleanupContext(ctx);
      expect(document.querySelector('#t2 p')).toBeNull();
    });

    it('reacts to disabled toggling after hydration', () => {
      const child2 = document.createElement('p');
      child2.textContent = 'toggle2';
      const disabled = signal(false);

      const ctx2 = hydratePortal(
        `<section id="origin2"><!--teleport-anchor--></section>` +
          `<div id="t2">${ssrBlock('<p>toggle2</p>')}</div>`,
        () => {
          const origin2 = document.querySelector('#origin2')!;
          insert(origin2, Portal({ target: '#t2', disabled: () => disabled.value, children: child2 }));
        },
      );

      expect(document.querySelector('#t2 p')).not.toBeNull();

      disabled.value = true;
      // Children move inline to the call site.
      expect(document.querySelector('#t2 p')).toBeNull();
      expect(document.querySelector('#origin2 p')).not.toBeNull();

      cleanupContext(ctx2);
    });

    it('removes the SSR children when mountAt bails during ancestor disposal', () => {
      // Reaches apply()'s adopted-block else branch: the parent scope is
      // already marked destroyed, an earlier-registered cleanup re-triggers
      // the Portal's still-live effect, apply() consumes the block, and
      // mountAt() silently bails — the SSR child nodes must be removed along
      // with the markers, not left orphaned in the DOM.
      const child = document.createElement('p');
      child.textContent = 'orphan';
      const target = signal<string | undefined>('#t');

      document.body.innerHTML =
        `<section><!--teleport-anchor--></section>` +
        `<div id="t">${'<!--teleport-start--><p>orphan</p><!--teleport-end-->'}</div>`;
      beginHydration(document.body);
      const ctx = createContext(null);
      pushContextStack(ctx);
      try {
        // Registered BEFORE Portal → runs first during disposal, while the
        // Portal's effect is still live and its `disposed` flag still false.
        onCleanup(() => {
          target.value = '#t';
        });
        Portal({ target: () => target.value, children: child });
        // Make the target unresolvable so the mount pass leaves the adopted
        // block unconsumed (defers to a microtask that never wins the race).
        target.value = undefined;
        ctx.onMount?.forEach((cb) => cb());
        // Dispose the owning scope: isDestroyed flips first, then the early
        // cleanup restores the target → effect → apply → mountAt bails.
        cleanupContext(ctx);
      } finally {
        popContextStack();
        endHydration();
      }

      const t = document.querySelector('#t')!;
      expect(t.querySelectorAll('p')).toHaveLength(0);
      expect(t.innerHTML).not.toContain('teleport-start');
      expect(t.innerHTML).not.toContain('teleport-end');
    });

    it('hydrates compiled [data-hk] children teleported outside the app root and defers onMount', () => {
      document.body.innerHTML =
        `<div id="app"><div data-hk="0"><!--teleport-anchor--></div></div>` +
        `<div id="modal-root">${ssrBlock('<section data-hk="1"><span>Modal</span></section>')}</div>`;

      const ssrApp = document.querySelector('#app > div')!;
      const ssrModal = document.querySelector('#modal-root > section')!;
      let modalHydratingInMount: boolean | undefined;

      const Modal = () => {
        const el = getRenderedElement('<section><span>Modal</span></section>')();
        onMount(() => {
          modalHydratingInMount = isHydrating();
        });
        return el;
      };

      const App = () => {
        const rootEl = getRenderedElement('<div></div>')();
        insert(rootEl, Portal({ target: '#modal-root', children: () => createComponent(Modal) }));
        return rootEl;
      };

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const app = hydrate(App, '#app');

      expect(warnSpy).not.toHaveBeenCalled();
      expect(document.querySelector('#app > div')).toBe(ssrApp);
      expect(document.querySelector('#modal-root > section')).toBe(ssrModal);
      expect(modalHydratingInMount).toBe(false);

      app?.unmount();
      expect(document.querySelector('#modal-root')?.innerHTML).toBe('');
    });

    it('scopes call-site teleport anchor discovery to hydrationRoot across multiple islands', () => {
      document.body.innerHTML =
        `<div id="island-a"><!--teleport-anchor--></div>` +
        `<div id="island-b"><!--teleport-anchor--></div>`;

      const islandA = document.querySelector('#island-a')!;
      const islandB = document.querySelector('#island-b')!;

      beginHydration(islandA);
      try {
        expect(consumeTeleportAnchor()).toBe(islandA.firstChild);
        // Must not steal island-b's anchor from outside hydrationRoot.
        expect(consumeTeleportAnchor()).toBeNull();
      } finally {
        endHydration();
      }

      beginHydration(islandB);
      try {
        expect(consumeTeleportAnchor()).toBe(islandB.firstChild);
      } finally {
        endHydration();
      }
    });

    it('hydrates disabled=true Portal inline children without duplicating SSR DOM', () => {
      document.body.innerHTML =
        `<div id="app"><div data-hk="0"><span data-hk="1">inline-ssr</span></div></div>` +
        `<div id="modal-root"></div>`;
      const ssrApp = document.querySelector('#app > div')!;
      const ssrInline = document.querySelector('#app span')!;

      const App = () => {
        const rootEl = getRenderedElement('<div></div>')();
        const portal = Portal({
          target: '#modal-root',
          disabled: true,
          children: () => getRenderedElement('<span>inline-ssr</span>')(),
        });
        insert(rootEl, portal);
        return rootEl;
      };

      const app = hydrate(App, '#app');

      expect(document.querySelector('#app > div')).toBe(ssrApp);
      const spans = document.querySelectorAll('#app span');
      expect(spans).toHaveLength(1);
      expect(spans[0]).toBe(ssrInline);

      app?.unmount();
    });
  });
});
