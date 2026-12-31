import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effect, signal } from '@estjs/signals';
import { createComponent } from '../src/component';
import { insert } from '../src/insert';
import { patchClass } from '../src/patch';
import { createApp } from '../src/renderer';
import { createScope, disposeScope, onCleanup, onDestroy, onMount, runWithScope } from '../src/scope';
import { createTestRoot, resetEnvironment } from './test-utils';

describe('createComponent', () => {
  beforeEach(() => {
    resetEnvironment();
  });

  it('returns raw DOM nodes directly without allocating a Component wrapper', () => {
    const el = document.createElement('section');
    const result = createComponent(() => el);
    expect(result).toBe(el);
  });

  it('does not implicitly wire on* callback props as root DOM events', () => {
    const onClick = vi.fn();
    const onClose = vi.fn();
    const btn = createComponent(() => document.createElement('button'), {
      onClick,
      onClose,
    } as any) as HTMLButtonElement;

    btn.click();
    btn.dispatchEvent(new Event('close'));

    expect(onClick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not implicitly fall through business-ambiguous props like title', () => {
    const el = createComponent(() => document.createElement('div'), {
      title: 'Order details',
    } as any) as Element;

    expect(el.getAttribute('title')).toBeNull();
  });

  it('falls through unconsumed class, style, and global attributes to a single root', () => {
    const el = createComponent(() => document.createElement('div'), {
      'id': 'card',
      'class': 'selected',
      'style': { color: 'red' },
      'aria-label': 'Card',
      'data-kind': 'summary',
    } as any) as HTMLElement;

    expect(el.id).toBe('card');
    expect(el.className).toBe('selected');
    expect(el.style.color).toBe('red');
    expect(el.getAttribute('aria-label')).toBe('Card');
    expect(el.dataset.kind).toBe('summary');
  });

  it('ignores comment nodes when resolving a single fallthrough root', () => {
    const el = document.createElement('div');
    const ref = signal<Element | null>(null);
    const scope = createScope(null);
    runWithScope(scope, () => {
      createComponent(() => [document.createComment('anchor'), el], {
        class: 'from-parent',
        ref,
      } as any);
    });

    expect(el.className).toBe('from-parent');
    expect(ref.value).toBe(el);
    disposeScope(scope);
    expect(ref.value).toBeNull();
  });

  it('forwards fallthrough attributes and ref through nested single-root components', () => {
    const ref = signal<Element | null>(null);
    const Inner = () => {
      const btn = document.createElement('button');
      btn.className = 'btn';
      return btn;
    };
    const Outer = () => createComponent(Inner);
    const scope = createScope(null);
    let btn: HTMLButtonElement | null = null;
    runWithScope(scope, () => {
      btn = createComponent(Outer, {
        'class': 'primary',
        'data-testid': 'submit',
        ref,
      } as any) as HTMLButtonElement;
    });

    expect(btn!.className).toBe('btn primary');
    expect(btn!.dataset.testid).toBe('submit');
    expect(ref.value).toBe(btn);
    disposeScope(scope);
    expect(ref.value).toBeNull();
  });

  it('stops nested fallthrough when an inner component sets inheritAttrs = false', () => {
    const Inner = Object.assign(() => document.createElement('button'), {
      inheritAttrs: false,
    });
    const Outer = () => createComponent(Inner);
    const btn = createComponent(Outer, {
      'class': 'blocked',
      'data-testid': 'blocked',
    } as any) as HTMLButtonElement;

    expect(btn.className).toBe('');
    expect(btn.dataset.testid).toBeUndefined();
  });

  it('does not fall through props consumed by the component or on multi-root results', () => {
    const Consumed = (props: { class?: string }) => {
      void props.class;
      return document.createElement('div');
    };
    const consumedEl = createComponent(Consumed, { class: 'used', id: 'kept' } as any) as Element;
    expect(consumedEl.className).toBe('');
    expect(consumedEl.id).toBe('kept');

    const MultiRoot = () => [document.createElement('div'), document.createElement('span')];
    const nodes = createComponent(MultiRoot, { class: 'multi', id: 'nope' } as any) as Element[];
    expect(nodes[0].className).toBe('');
    expect(nodes[1].className).toBe('');
    expect(nodes[0].id).toBe('');
  });

  it('preserves fallthrough class when component updates its own reactive class and vice versa', () => {
    const active = signal(true);
    const extra = signal('parent-a');
    const Comp = () => {
      const el = document.createElement('div');
      let prev = '';
      effect(() => {
        const next = active.value ? 'self-on' : 'self-off';
        patchClass(el, prev, next);
        prev = next;
      });
      return el;
    };
    const scope = createScope(null);
    let el!: HTMLElement;
    runWithScope(scope, () => {
      el = createComponent(Comp, {
        get class() {
          return extra.value;
        },
      } as any) as HTMLElement;
    });

    expect(el.classList.contains('self-on')).toBe(true);
    expect(el.classList.contains('parent-a')).toBe(true);

    active.value = false;
    expect(el.classList.contains('self-off')).toBe(true);
    expect(el.classList.contains('parent-a')).toBe(true);

    extra.value = 'parent-b';
    expect(el.classList.contains('self-off')).toBe(true);
    expect(el.classList.contains('parent-a')).toBe(false);
    expect(el.classList.contains('parent-b')).toBe(true);

    disposeScope(scope);
  });

  it('merges fallthrough style reactively and removes cleared keys only', () => {
    const color = signal('red');
    const bg = signal<string | undefined>('yellow');
    const Comp = () => {
      const el = document.createElement('div');
      el.style.margin = '4px';
      return el;
    };
    const scope = createScope(null);
    let el!: HTMLElement;
    runWithScope(scope, () => {
      el = createComponent(Comp, {
        get style() {
          return { color: color.value, backgroundColor: bg.value };
        },
      } as any) as HTMLElement;
    });

    expect(el.style.margin).toBe('4px');
    expect(el.style.color).toBe('red');
    expect(el.style.backgroundColor).toBe('yellow');

    color.value = 'blue';
    bg.value = undefined;
    expect(el.style.margin).toBe('4px');
    expect(el.style.color).toBe('blue');
    expect(el.style.backgroundColor).toBe('');

    disposeScope(scope);
  });

  it('does not track signal ref reads in an enclosing insert() effect', () => {
    const root = createTestRoot();
    const ref = signal<Element | null>(null);
    let runs = 0;

    const app = createApp(() => {
      const host = document.createElement('div');
      insert(host, () => {
        runs++;
        return createComponent(() => document.createElement('span'), { ref } as any);
      });
      return host;
    }, root);

    expect(runs).toBe(1);
    expect(ref.value?.tagName).toBe('SPAN');
    app?.unmount();
    expect(ref.value).toBeNull();
  });

  it('supports function ref, signal ref restoration, and getter-wrapped ref', () => {
    const fnRef = vi.fn();
    const prevEl = document.createElement('p');
    const sigRef = signal<Element | null>(prevEl);
    const scope = createScope(null);
    let el1!: Element;
    let el2!: Element;

    runWithScope(scope, () => {
      el1 = createComponent(() => document.createElement('div'), {
        get ref() {
          return fnRef;
        },
      } as any) as Element;
      el2 = createComponent(() => document.createElement('span'), {
        ref: sigRef,
      } as any) as Element;
    });

    expect(fnRef).toHaveBeenCalledWith(el1);
    expect(sigRef.value).toBe(el2);

    disposeScope(scope);
    expect(fnRef).toHaveBeenCalledWith(null);
    expect(sigRef.value).toBe(prevEl);
  });

  it('supports render-function components (function returning function)', () => {
    const root = createTestRoot();
    const label = signal('v1');
    const Comp = () => (props: { prefix: string }) => {
      const el = document.createElement('span');
      insert(el, () => `${props.prefix}:${label.value}`);
      return el;
    };

    const app = createApp(() => createComponent(Comp, { prefix: 'item' }), root);
    expect(root.textContent).toBe('item:v1');
    label.value = 'v2';
    expect(root.textContent).toBe('item:v2');
    app?.unmount();
  });

  it('runs onMount once after mount, onDestroy/onCleanup on unmount, and disposes scope on throw', () => {
    const root = createTestRoot();
    const order: string[] = [];

    const app = createApp(() => {
      const el = document.createElement('div');
      onMount(() => {
        order.push(`mount:${el.isConnected}`);
      });
      onDestroy(() => order.push('destroy'));
      onCleanup(() => order.push('cleanup'));
      return el;
    }, root);

    expect(order).toEqual(['mount:true']);
    app?.unmount();
    expect(order).toEqual(['mount:true', 'destroy', 'cleanup']);

    const cleanedOnThrow = vi.fn();
    expect(() =>
      createComponent(() => {
        onCleanup(cleanedOnThrow);
        throw new Error('render boom');
      }),
    ).toThrow('render boom');
    expect(cleanedOnThrow).toHaveBeenCalledOnce();
  });
});
