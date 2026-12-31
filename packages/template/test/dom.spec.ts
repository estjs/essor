import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@estjs/signals';
import * as templateRuntime from '../src/index';
import { createComponent } from '../src/component';
import {
  child,
  insertNode,
  memoEffect,
  next,
  normalizeNode,
  nthChild,
  removeNode,
} from '../src/dom';
import { insert } from '../src/insert';
import { insertText } from '../src/text';
import { getRenderedElement } from '../src/hydration';
import { getNextMarker } from '../src/hydration/cursor';
import { beginHydration, endHydration } from '../src/hydration/hydrate';
import {
  cleanupContext,
  createContext,
  createTestRoot,
  popContextStack,
  pushContextStack,
  resetEnvironment,
} from './test-utils';

describe('dom helpers', () => {
  beforeEach(() => {
    resetEnvironment();
    endHydration();
  });

  afterEach(() => {
    endHydration();
  });

  it('exports insertText instead of legacy insertTextContent', () => {
    const rt = templateRuntime as Record<string, unknown>;
    expect(rt.insertText).toBeTypeOf('function');
    expect(rt.insertTextContent).toBeUndefined();
  });

  it('adopts the unique matching SSR Text for insertText hydration', () => {
    const root = document.createElement('div');
    root.innerHTML = '<title data-hk="0">server title</title>';
    const parent = root.firstElementChild as HTMLTitleElement;
    const ssrText = parent.firstChild as Text;
    beginHydration(root);
    expect(getRenderedElement('<title></title>')()).toBe(parent);
    const context = createContext(null);
    pushContextStack(context);

    try {
      insertText(parent, () => 'server title');

      expect(parent.childNodes).toHaveLength(1);
      expect(parent.firstChild).toBe(ssrText);
    } finally {
      popContextStack();
      cleanupContext(context);
    }
  });

  it('replaces stale children when insertText hydration does not match a single Text', () => {
    const root = document.createElement('div');
    root.innerHTML = '<style data-hk="0">fresh</style>';
    const parent = root.firstElementChild as HTMLStyleElement;
    const staleText = parent.firstChild as Text;
    const staleComment = document.createComment('stale marker');
    parent.appendChild(staleComment);
    beginHydration(root);
    expect(getRenderedElement('<style></style>')()).toBe(parent);
    const context = createContext(null);
    pushContextStack(context);

    try {
      insertText(parent, () => 'fresh');

      expect(parent.childNodes).toHaveLength(1);
      expect(parent.firstChild?.nodeType).toBe(Node.TEXT_NODE);
      expect(parent.firstChild?.textContent).toBe('fresh');
      expect(staleText.isConnected).toBe(false);
      expect(staleComment.isConnected).toBe(false);
    } finally {
      popContextStack();
      cleanupContext(context);
    }
  });

  it('normalizes nested text values and updates the same Text node reactively', () => {
    const parent = document.createElement('textarea');
    const value = signal<unknown>(['A', 1, [null, false, 'B']]);
    const context = createContext(null);
    pushContextStack(context);

    try {
      insertText(parent, () => value.value);

      const rendered = parent.firstChild as Text;
      expect(rendered.data).toBe('A1B');

      value.value = ['C', true, 0, undefined];

      expect(parent.firstChild).toBe(rendered);
      expect(rendered.data).toBe('Ctrue0');
      expect(parent.childNodes).toHaveLength(1);
    } finally {
      popContextStack();
      cleanupContext(context);
    }
  });

  it('stops insertText updates during scope cleanup', () => {
    const parent = document.createElement('title');
    const value = signal('first');
    const context = createContext(null);
    pushContextStack(context);
    insertText(parent, () => value.value);
    popContextStack();

    const rendered = parent.firstChild as Text;
    cleanupContext(context);
    value.value = 'late';

    expect(rendered.data).toBe('first');
  });

  it('removes native nodes from their parent', () => {
    const parent = document.createElement('div');
    const el = document.createElement('span');
    parent.appendChild(el);

    removeNode(el);

    expect(parent.childNodes).toHaveLength(0);
  });

  it('inserts nodes created by createComponent before anchors', () => {
    const parent = document.createElement('div');
    const anchor = document.createElement('p');
    anchor.textContent = 'anchor';
    parent.appendChild(anchor);

    const node = createComponent(() => {
      const span = document.createElement('span');
      span.textContent = 'component';
      return span;
    });

    insertNode(parent, node, anchor);
    expect(parent.innerHTML).toBe('<span>component</span><p>anchor</p>');
  });

  it('normalizes primitives into text nodes and preserves existing nodes', () => {
    const existing = document.createElement('button');
    const textNode = document.createTextNode('raw-text');
    const fromString = normalizeNode('hello');
    const fromFalsy = normalizeNode(false);

    expect(normalizeNode(existing)).toBe(existing);
    expect(normalizeNode(textNode)).toBe(textNode);
    expect(fromString.nodeType).toBe(Node.TEXT_NODE);
    expect(fromString.textContent).toBe('hello');
    expect(fromFalsy.nodeType).toBe(Node.TEXT_NODE);
    expect(fromFalsy.textContent).toBe('');
  });

  it('normalizes plain objects into text nodes and emits a warning', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const obj = { foo: 'bar' };
    const result = normalizeNode(obj);

    expect(result.nodeType).toBe(Node.TEXT_NODE);
    expect(result.textContent).toBe('[object Object]');
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('normalizes nested objects and arrays as text nodes', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = normalizeNode([{ a: 1 }, 'b']);
    expect(result.nodeType).toBe(Node.TEXT_NODE);
    warnSpy.mockRestore();
  });

  it('normalizes objects with custom toString', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = normalizeNode({ toString: () => 'custom-text' });
    expect(result.textContent).toBe('custom-text');
    warnSpy.mockRestore();
  });

  describe('tree traversal', () => {
    it('child returns first child or null', () => {
      const parent = document.createElement('div');
      expect(child(parent)).toBeNull();
      const first = document.createElement('span');
      parent.appendChild(first);
      expect(child(parent)).toBe(first);
    });

    it('next returns sibling correctly', () => {
      const parent = document.createElement('div');
      const a = document.createElement('a');
      const b = document.createElement('b');
      parent.append(a, b);
      expect(next(a)).toBe(b);
      expect(next(b)).toBeNull();
    });

    it('nthChild returns correctly', () => {
      const parent = document.createElement('div');
      const n1 = document.createElement('span');
      const n2 = document.createElement('span');
      const n3 = document.createElement('span');
      parent.append(n1, n2, n3);

      expect(nthChild(parent, 0)).toBe(n1);
      expect(nthChild(parent, 1)).toBe(n2);
      expect(nthChild(parent, 2)).toBe(n3);
      expect(nthChild(parent, 3)).toBeNull();
      expect(nthChild(n1, 1)).toBeNull();
    });
  });

  describe('insert', () => {
    it('adopts initial nodes collected by getNextMarker() without detaching them', () => {
      const root = createTestRoot();
      const start = document.createComment('$');
      const ssrSpan = document.createElement('span');
      ssrSpan.textContent = 'ssr';
      const end = document.createComment('/');
      root.append(start, ssrSpan, end);
      beginHydration(root);

      const [marker, initial] = getNextMarker(start);
      start.remove();

      const clientSpan = document.createElement('span');
      clientSpan.textContent = 'ssr';
      insert(root, () => clientSpan, marker!, initial);

      expect(root.firstChild).toBe(ssrSpan);
      expect(ssrSpan.isConnected).toBe(true);
      expect(marker?.parentNode).toBe(root);
    });

    it('replaces mismatched initial nodes when element tag names differ', () => {
      const root = createTestRoot();
      const start = document.createComment('$');
      const stale = document.createElement('span');
      const end = document.createComment('/');
      root.append(start, stale, end);
      beginHydration(root);

      const [marker, initial] = getNextMarker(start);
      start.remove();

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const clientEl = document.createElement('div');
      clientEl.textContent = 'fresh';
      insert(root, () => clientEl, marker!, initial);

      expect(stale.isConnected).toBe(false);
      expect(root.firstChild).toBe(clientEl);
      expect(marker?.parentNode).toBe(root);
      warnSpy.mockRestore();
    });

    it('keeps legacy conservative mismatch cleanup when no initial nodes are provided', () => {
      const root = createTestRoot();
      const staticSibling = document.createElement('span');
      const matchedTail = document.createElement('em');
      root.append(staticSibling, matchedTail);
      beginHydration(root);

      const clientRoot = document.createElement('main');
      const clientTail = document.createElement('em');
      insert(root, () => [clientRoot, clientTail]);

      expect(root.firstChild).toBe(staticSibling);
      expect(staticSibling.isConnected).toBe(true);
      expect(matchedTail.isConnected).toBe(false);
      expect([...root.childNodes]).toEqual([staticSibling, clientRoot, clientTail]);
    });

    it('inserts reactive nodes and updates them cleanly', () => {
      const context = createContext(null);
      const root = createTestRoot();
      const flag = signal(false);
      pushContextStack(context);

      insert(root, () => document.createTextNode(flag.value ? 'second' : 'first'));
      popContextStack();

      expect(root.textContent).toBe('first');
      flag.value = true;
      expect(root.textContent).toBe('second');
      cleanupContext(context);
    });

    it('supports inserting static nodes and strings', () => {
      const root = createTestRoot();
      const span = document.createElement('span');
      span.textContent = 'static';
      insert(root, span);
      expect(root.textContent).toBe('static');

      const root2 = document.createElement('div');
      insert(root2, 'Hello World');
      expect(root2.textContent).toBe('Hello World');
    });

    it('preserves nested static node order before an existing anchor', () => {
      const root = createTestRoot();
      const first = document.createElement('span');
      const second = document.createElement('strong');
      const anchor = document.createElement('i');
      root.appendChild(anchor);

      insert(root, [first, [second]], anchor);

      expect([...root.childNodes]).toEqual([first, second, anchor]);
    });

    it('appends static children when the anchor has left the parent', () => {
      const root = document.createElement('div');
      const anchor = document.createComment('end');
      root.append('first', anchor);
      anchor.remove();

      insert(root, 'second', anchor);

      expect(root.textContent).toBe('firstsecond');
    });

    it('handles insert when no active context exists or parent is null', () => {
      const root = createTestRoot();
      expect(() => insert(root, document.createTextNode('no-context'))).not.toThrow();
      expect(root.textContent).toBe('no-context');
      expect(() => insert(null as any, document.createTextNode('test'))).not.toThrow();
    });

    it('inserts nodes with before reference', () => {
      const root = createTestRoot();
      const first = document.createTextNode('first');
      const second = document.createTextNode('second');
      root.appendChild(second);

      insert(root, first, second);

      expect(root.textContent).toBe('firstsecond');
    });

    it('renders plain objects and reactive object factories as text content', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const context = createContext(null);
      const root = createTestRoot();
      pushContextStack(context);

      insert(root, { message: 'hello' } as any);
      expect(root.textContent).toBe('[object Object]');

      const root2 = document.createElement('div');
      insert(root2, () => ({ key: 'value' }));
      expect(root2.textContent).toBe('[object Object]');

      const root3 = document.createElement('div');
      insert(root3, { toString: () => 'custom-render' } as any);
      expect(root3.textContent).toBe('custom-render');

      popContextStack();
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
      cleanupContext(context);
    });

    it('updates sole-child primitive reactive text in place without replacing the Text node', () => {
      const context = createContext(null);
      const root = createTestRoot();
      const value = signal('one');
      pushContextStack(context);

      insert(root, () => value.value);
      popContextStack();

      const firstNode = root.firstChild;
      expect(firstNode?.nodeType).toBe(Node.TEXT_NODE);
      expect(firstNode?.textContent).toBe('one');

      value.value = 'two';
      expect(root.firstChild).toBe(firstNode);
      expect(firstNode?.textContent).toBe('two');

      value.value = '';
      expect(root.textContent).toBe('');

      value.value = 'three';
      expect(root.textContent).toBe('three');

      cleanupContext(context);
    });

    it('replaces explicit Text nodes instead of patching their text into the old node', () => {
      const context = createContext(null);
      const root = createTestRoot();
      const useSecond = signal(false);
      const first = document.createTextNode('first');
      const second = document.createTextNode('second');
      pushContextStack(context);

      insert(root, () => (useSecond.value ? second : first));
      popContextStack();

      expect(root.firstChild).toBe(first);

      useSecond.value = true;
      expect(root.firstChild).toBe(second);
      expect(root.firstChild?.textContent).toBe('second');

      cleanupContext(context);
    });

    it('expands a DocumentFragment into its children directly', () => {
      const root = createTestRoot();
      const frag = document.createDocumentFragment();
      const x = document.createElement('i');
      const y = document.createElement('b');
      frag.append(x, y);

      insert(root, frag);

      expect([...root.childNodes]).toEqual([x, y]);
      expect(root.contains(x)).toBe(true);
      expect(root.contains(y)).toBe(true);
    });

    it('disposes effects created in dynamic native branches when switching branches', () => {
      const root = createTestRoot();
      const show = signal(true);
      const count = signal(0);
      let branchRuns = 0;

      const scope = createContext(null);
      pushContextStack(scope);
      insert(root, () => {
        if (!show.value) return null;
        const el = document.createElement('div');
        memoEffect(() => {
          branchRuns++;
          el.textContent = String(count.value);
        });
        return el;
      });
      popContextStack();

      expect(branchRuns).toBe(1);
      show.value = false;
      count.value = 1;
      count.value = 2;
      expect(branchRuns).toBe(1);

      cleanupContext(scope);
    });

    it('isolates nested Reactive Child thunks so inner updates do not re-invoke outer factory', () => {
      const root = createTestRoot();
      const inner = signal('a');
      let outerRuns = 0;
      const scope = createContext(null);
      pushContextStack(scope);
      insert(root, () => {
        outerRuns++;
        return () => inner.value;
      });
      popContextStack();

      expect(outerRuns).toBe(1);
      expect(root.textContent).toBe('a');
      inner.value = 'b';
      expect(outerRuns).toBe(1);
      expect(root.textContent).toBe('b');

      cleanupContext(scope);
    });

    it('unwraps Signal values inside insertText', () => {
      const root = createTestRoot();
      const title = document.createElement('title');
      root.appendChild(title);
      const label = signal('initial');

      const scope = createContext(null);
      pushContextStack(scope);
      insertText(title, label);
      popContextStack();

      expect(title.textContent).toBe('initial');
      label.value = 'updated';
      expect(title.textContent).toBe('updated');

      cleanupContext(scope);
    });
  });
});
