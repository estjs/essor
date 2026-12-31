import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive, signal } from '@estjs/signals';
import { SPREAD_NAME } from '../src/constants';
import {
  getRenderedElement,
  hydrate,
  patchAttrHydrate,
  patchClassHydrate,
  patchStyleHydrate,
} from '../src/hydration';
import { beginHydration, endHydration } from '../src/hydration/hydrate';
import { adoptAttr, adoptClass, adoptStyle } from '../src/hydration/attrs';
import {
  claimHydrationNode,
  claimUnmarkedNodes,
  getNextMarker,
  isHydrationNodeClaimed,
  runWithoutHydration,
} from '../src/hydration/cursor';
import { consumeTeleportAnchor, consumeTeleportBlock } from '../src/hydration/portal';
import { isHydrating, isNodeHydrated, markNodeHydrated } from '../src/hydration/state';
import { createApp } from '../src/renderer';
import { memoEffect } from '../src/dom';
import { getHydrationKey, onMount, resetHydrationKey } from '../src/scope';
import { resetEnvironment } from './test-utils';

describe('hydration utilities', () => {
  beforeEach(() => {
    resetEnvironment();
    resetHydrationKey();
    endHydration();
  });

  afterEach(() => {
    endHydration();
    resetHydrationKey();
    vi.restoreAllMocks();
  });

  it('increments and resets hydration keys', () => {
    expect(getHydrationKey()).toBe('0');
    expect(getHydrationKey()).toBe('1');

    resetHydrationKey();

    expect(getHydrationKey()).toBe('0');
  });

  it('reuses SSR nodes during hydration and keeps the first duplicate key', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div data-hk="0">first</div>
      <div data-hk="0">second</div>
      <span data-hk="1">third</span>
    `;
    document.body.appendChild(root);

    beginHydration(root);

    const firstFactory = getRenderedElement('<div>client-first</div>');
    const secondFactory = getRenderedElement('<span>client-second</span>');

    expect(isHydrating()).toBe(true);
    expect(firstFactory()).toBe(root.children[0]);
    expect(secondFactory()).toBe(root.children[2]);
  });

  it('falls back to CSR creation and warns when a hydration key is missing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = document.createElement('div');
    root.innerHTML = '<div data-hk="0">server</div>';
    document.body.appendChild(root);

    beginHydration(root);

    const firstFactory = getRenderedElement('<div>server</div>');
    const missingFactory = getRenderedElement('<button class="client">client</button>');

    expect(firstFactory()).toBe(root.firstElementChild);

    const fallback = missingFactory();
    expect(fallback.tagName).toBe('BUTTON');
    expect(fallback.className).toBe('client');
    expect(fallback.textContent).toBe('client');
    expect(fallback).not.toBe(root.firstElementChild);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '[Essor warn]: [essor] hydration mismatch: no SSR element for key "1"',
      ),
    );
  });

  it('creates reusable CSR templates when not hydrating', () => {
    const factory = getRenderedElement('<button data-role="action">Click</button>');

    const first = factory();
    const second = factory();

    expect(first.tagName).toBe('BUTTON');
    expect((first as HTMLElement).dataset.role).toBe('action');
    expect(first.isEqualNode(second)).toBe(true);
    expect(first).not.toBe(second);
  });

  describe('hyd-03: key claim validates the root tag', () => {
    it('adopts the SSR node when key AND tag match', () => {
      const root = document.createElement('div');
      root.innerHTML = `<div data-hk="0">ok</div>`;
      document.body.appendChild(root);
      beginHydration(root);

      const factory = getRenderedElement('<div>ok</div>');
      expect(factory()).toBe(root.children[0]);

      root.remove();
    });

    it('falls back to CSR and removes the SSR node when the tag mismatches', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const root = document.createElement('div');
      root.innerHTML = `<span data-hk="0">wrong</span>`;
      document.body.appendChild(root);
      const ssrNode = root.children[0];
      beginHydration(root);

      // Template expects a <div>, the registry holds a <span> under key 0.
      const factory = getRenderedElement('<div>right</div>');
      const el = factory();

      expect(el.tagName).toBe('DIV');
      expect(el).not.toBe(ssrNode);
      // The wrong SSR node must not linger next to the CSR replacement.
      expect(ssrNode.isConnected).toBe(false);
      expect(warnSpy).toHaveBeenCalled();

      root.remove();
    });

    it('is case-insensitive on tag names', () => {
      const root = document.createElement('div');
      root.innerHTML = `<section data-hk="0">x</section>`;
      document.body.appendChild(root);
      beginHydration(root);

      const factory = getRenderedElement('<SECTION>x</SECTION>');
      expect(factory()).toBe(root.children[0]);

      root.remove();
    });

    it('adopts an SSR SVG root despite foreign-namespace tagName casing', () => {
      // SVG (and other non-HTML-namespace) elements keep their original
      // lowercase tagName ('svg', not 'SVG'). The root-tag validation must
      // not misread that as a structural mismatch and rebuild the subtree.
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const root = document.createElement('div');
      root.innerHTML = `<svg data-hk="0"><circle r="5"></circle></svg>`;
      document.body.appendChild(root);
      const ssrSvg = root.firstElementChild!;
      expect(ssrSvg.tagName).toBe('svg'); // sanity: foreign namespace casing
      beginHydration(root);

      const factory = getRenderedElement('<svg><circle r="5"></circle></svg>');
      expect(factory()).toBe(ssrSvg);
      expect(ssrSvg.isConnected).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();

      root.remove();
    });
  });

  it('walks Solid-style single-marker hydration ranges including nested markers', () => {
    const root = document.createElement('div');
    const start = document.createComment('$');
    const innerText = document.createTextNode('outer');
    const nestedStart = document.createComment('$');
    const nestedEl = document.createElement('span');
    const nestedEnd = document.createComment('/');
    const end = document.createComment('/');
    const after = document.createElement('p');
    root.append(start, innerText, nestedStart, nestedEl, nestedEnd, end, after);
    document.body.appendChild(root);

    const [marker, nodes] = getNextMarker(start);
    expect(marker).toBe(end);
    expect(nodes).toEqual([innerText, nestedStart, nestedEl, nestedEnd]);
    root.remove();
  });

  it('tracks depth across streaming Suspense markers ($!s:)', () => {
    const root = document.createElement('div');
    const start = document.createComment('$!s:s0');
    const innerStart = document.createComment('$');
    const inner = document.createElement('em');
    const innerEnd = document.createComment('/');
    const end = document.createComment('/');
    root.append(start, innerStart, inner, innerEnd, end);
    document.body.appendChild(root);

    const [marker, nodes] = getNextMarker(start);
    expect(marker).toBe(end);
    expect(nodes).toEqual([innerStart, inner, innerEnd]);
    root.remove();
  });

  it('returns null marker when closing comment is missing', () => {
    const root = document.createElement('div');
    const start = document.createComment('$');
    const orphan = document.createElement('strong');
    root.append(start, orphan);
    document.body.appendChild(root);

    const [marker, nodes] = getNextMarker(start);
    expect(marker).toBeNull();
    expect(nodes).toEqual([orphan]);
    root.remove();
  });

  it('suppresses DOM writes during hydration and resumes them afterwards', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);

    beginHydration(document.body);

    patchClassHydrate(el, '', 'active');
    patchAttrHydrate(el, 'title', null, 'hello');
    patchStyleHydrate(el, null, { color: 'red' });

    expect(el.className).toBe('');
    expect(el.getAttribute('title')).toBeNull();
    expect(el.style.color).toBe('');

    endHydration();

    patchClassHydrate(el, '', 'active');
    patchAttrHydrate(el, 'title', null, 'hello');
    patchStyleHydrate(el, null, { color: 'red' });

    expect(el.className).toBe('active');
    expect(el.getAttribute('title')).toBe('hello');
    expect(el.style.color).toBe('red');
  });

  it('forwards isSVG in getRenderedElement for post-hydration and CSR fallback templates', () => {
    const svgNs = 'http://www.w3.org/2000/svg';
    const postHydrationFactory = getRenderedElement('<circle cx="5" cy="5" r="4"></circle>', true);
    const circle = postHydrationFactory();
    expect(circle.namespaceURI).toBe(svgNs);
    expect(circle.tagName).toBe('circle');

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = document.createElement('div');
    root.innerHTML = '<div data-hk="0">wrong-tag</div>';
    document.body.appendChild(root);
    beginHydration(root);

    const fallbackFactory = getRenderedElement('<path d="M0 0"></path>', true);
    const path = fallbackFactory();
    expect(path.namespaceURI).toBe(svgNs);
    expect(path.tagName).toBe('path');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('hydration mismatch'));
    root.remove();
  });

  it('runs onMount hooks after endHydration so client-only signal updates patch the DOM', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div data-hk="0" class="light" data-theme="light"></div>';
    document.body.appendChild(root);

    const theme = signal('light');
    let hydratingInMount: boolean | undefined;

    const App = () => {
      const el = getRenderedElement(
        '<div class="light" data-theme="light"></div>',
      )() as HTMLElement;
      memoEffect((prev) => {
        const next = theme.value;
        patchClassHydrate(el, prev, next);
        patchAttrHydrate(el, 'data-theme', prev, next);
        patchStyleHydrate(el, null, { color: next === 'dark' ? 'white' : 'black' });
        return next;
      }, 'light');
      onMount(() => {
        hydratingInMount = isHydrating();
        theme.value = 'dark';
      });
      return el;
    };

    const app = hydrate(App, root);
    const el = root.firstElementChild as HTMLElement;
    expect(hydratingInMount).toBe(false);
    expect(el.className).toBe('dark');
    expect(el.dataset.theme).toBe('dark');
    expect(el.style.color).toBe('white');

    app?.unmount();
    root.remove();
  });

  it('suspends hydration during runWithoutHydration and restores it on exit', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div data-hk="0"></div>';
    document.body.appendChild(root);
    beginHydration(root);

    let insideHydrating: boolean | undefined;
    runWithoutHydration(() => {
      insideHydrating = isHydrating();
    });

    expect(insideHydrating).toBe(false);
    expect(isHydrating()).toBe(true);
    root.remove();
  });

  it('adopts styles cleanly without allocating probe DOM elements', () => {
    const foreignDocument = document.implementation.createHTMLDocument('foreign');
    const root = foreignDocument.createElement('div');
    const node = foreignDocument.createElement('span');
    root.appendChild(node);
    const createElement = vi.spyOn(foreignDocument, 'createElement');

    beginHydration(root);
    adoptStyle(node, { color: 'red' });

    expect(createElement).not.toHaveBeenCalled();
    expect(node.style.color).toBe('red');
  });

  it('adopts class mismatches on SVG nodes through the attribute path', () => {
    const root = document.createElement('div');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    root.appendChild(svg);
    beginHydration(root);

    adoptClass(svg, 'icon active', true);

    expect(svg.getAttribute('class')).toBe('icon active');
  });

  it('recovers a root tag mismatch to the same DOM as a pure client render', () => {
    const hydrated = document.createElement('div');
    hydrated.innerHTML = '<div data-hk="0"><span>stale</span></div>';
    document.body.appendChild(hydrated);
    const client = document.createElement('div');
    document.body.appendChild(client);
    const App = () => getRenderedElement('<section data-hk="0"><strong>fresh</strong></section>')();

    const hydratedApp = hydrate(App, hydrated);
    const clientApp = createApp(App, client);

    expect(hydrated.innerHTML).toBe(client.innerHTML);
    hydratedApp?.unmount();
    clientApp?.unmount();
    hydrated.remove();
    client.remove();
  });

  it('patches SVG class after hydration even when callers omit the isSVG flag', () => {
    // Regression: a post-hydration reactive class update on an SVG element hits
    // patchClass(el, ...), whose default `el.className =` path throws because an
    // SVG element's className is a read-only SVGAnimatedString. The compiler now
    // forwards isSVG=true so the runtime routes through setAttribute('class').
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    document.body.appendChild(svg);

    beginHydration(document.body);
    // Suppressed during hydration — matches server markup, no throw.
    expect(() => patchClassHydrate(svg, null, 'icon', true)).not.toThrow();
    endHydration();

    // Post-hydration updates infer SVG namespace when the compiler omits a flag.
    expect(() => patchClassHydrate(svg, null, 'icon')).not.toThrow();
    expect(svg.getAttribute('class')).toBe('icon');
  });

  describe('claimUnmarkedNodes', () => {
    it('keeps legacy empty-text claiming when no paired start is provided', () => {
      const root = document.createElement('div');
      const existing = document.createTextNode('');
      root.appendChild(existing);
      document.body.appendChild(root);
      beginHydration(root);

      const claimed = claimUnmarkedNodes(root, [document.createTextNode('')]);

      expect(claimed).toEqual([existing]);
      expect([...root.childNodes]).toEqual([existing]);
    });

    it('splits browser-merged text nodes back to expected boundaries', () => {
      const root = document.createElement('div');
      document.body.appendChild(root);

      // Simulate SSR producing three adjacent text nodes that the browser
      // merges into a single text node: "Hello, beautiful World"
      const merged = document.createTextNode('Hello, beautiful World');
      root.appendChild(merged);

      beginHydration(root);

      const expected = [
        document.createTextNode('Hello, '),
        document.createTextNode('beautiful '),
        document.createTextNode('World'),
      ];

      const claimed = claimUnmarkedNodes(root, expected, undefined);
      expect(claimed).not.toBeNull();
      expect(claimed).toHaveLength(3);
      expect(claimed![0].textContent).toBe('Hello, ');
      expect(claimed![1].textContent).toBe('beautiful ');
      expect(claimed![2].textContent).toBe('World');

      // All three should be real DOM nodes under the parent
      expect(claimed![0].parentNode).toBe(root);
      expect(claimed![1].parentNode).toBe(root);
      expect(claimed![2].parentNode).toBe(root);

      // DOM order should be preserved
      expect(claimed![0].nextSibling).toBe(claimed![1]);
      expect(claimed![1].nextSibling).toBe(claimed![2]);

      endHydration();
    });

    it('claims empty text nodes inside browser-merged adjacent text', () => {
      const root = document.createElement('div');
      document.body.appendChild(root);

      const merged = document.createTextNode('HelloWorld');
      root.appendChild(merged);

      beginHydration(root);

      const expected = [
        document.createTextNode(''),
        document.createTextNode('Hello'),
        document.createTextNode(''),
        document.createTextNode('World'),
      ];

      const claimed = claimUnmarkedNodes(root, expected, undefined);

      expect(claimed).not.toBeNull();
      expect(claimed).toHaveLength(4);
      expect(claimed!.map((node) => node.textContent)).toEqual(['', 'Hello', '', 'World']);
      expect([...root.childNodes].map((node) => node.textContent)).toEqual([
        '',
        'Hello',
        '',
        'World',
      ]);

      endHydration();
    });

    // hyd-02: a failed claim removes the ALREADY-CLAIMED tail nodes so the
    // CSR fallback does not duplicate content. The mismatching cursor node is
    // deliberately NOT removed: the backward walk has no left boundary, so on
    // a mismatch the cursor may already sit outside this insert's SSR window
    // (a preceding static sibling, or content owned by an earlier insert) —
    // removing it would destroy nodes this call never owned.
    it('keeps the unclaimed cursor node on a full mismatch (HYD-02)', () => {
      const root = document.createElement('div');
      // SSR rendered a <span>; the client render expects a <div>.
      const ssrSpan = document.createElement('span');
      ssrSpan.textContent = 'ssr';
      root.appendChild(ssrSpan);
      document.body.appendChild(root);
      beginHydration(root);

      const expected = [document.createElement('div')];
      const claimed = claimUnmarkedNodes(root, expected, undefined);

      expect(claimed).toBeNull();
      // Assertion updated for the cursor-safety fix: the cursor node was
      // never claimed by this call, so it must survive — it may not even
      // belong to this insert's SSR window.
      expect(ssrSpan.isConnected).toBe(true);

      root.remove();
    });

    it('removes already-matched tail nodes on a mid-window mismatch (HYD-02)', () => {
      const root = document.createElement('div');
      // Client expects [div, em]; SSR has [span, em] — em matches (tail) and
      // was claimed, so it is cleaned up. The span is the unclaimed cursor
      // and must survive (assertion updated for the cursor-safety fix).
      const ssrSpan = document.createElement('span');
      const ssrEm = document.createElement('em');
      root.append(ssrSpan, ssrEm);
      document.body.appendChild(root);
      beginHydration(root);

      const expected = [document.createElement('div'), document.createElement('em')];
      const claimed = claimUnmarkedNodes(root, expected, undefined);

      expect(claimed).toBeNull();
      expect(ssrEm.isConnected).toBe(false);
      expect(ssrSpan.isConnected).toBe(true);

      root.remove();
    });

    it('does not remove preceding static siblings outside the SSR window on mismatch', () => {
      const root = document.createElement('div');
      // A static text node precedes the SSR slot content. The client expects
      // MORE nodes than the SSR window contains, so the backward walk crosses
      // the window's left edge and lands on the static node when it fails.
      const staticText = document.createTextNode('static');
      const ssrSpan = document.createElement('span');
      root.append(staticText, ssrSpan);
      document.body.appendChild(root);
      beginHydration(root);

      const expected = [document.createElement('span'), document.createElement('span')];
      const claimed = claimUnmarkedNodes(root, expected, undefined);

      expect(claimed).toBeNull();
      // The claimed tail is cleaned up so the CSR fallback cannot duplicate it…
      expect(ssrSpan.isConnected).toBe(false);
      // …but the static neighbor the walk strayed onto is untouched.
      expect(staticText.parentNode).toBe(root);
      expect(root.textContent).toContain('static');

      root.remove();
    });
  });
});

describe('hydration edge contracts', () => {
  beforeEach(() => {
    resetEnvironment();
    resetHydrationKey();
    endHydration();
  });

  afterEach(() => {
    endHydration();
    resetHydrationKey();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('gathers portal anchors and returns malformed blocks as mismatches', () => {
    const root = document.createElement('main');
    const callsite = document.createComment('teleport-anchor');
    const target = document.createElement('aside');
    target.append(
      document.createComment('teleport-start'),
      document.createElement('span'),
      document.createComment('teleport-end'),
    );
    root.append(callsite, target);
    document.body.appendChild(root);

    beginHydration(root);

    expect(consumeTeleportAnchor()).toBe(callsite);
    expect(consumeTeleportAnchor()).toBeNull();
    const block = consumeTeleportBlock(target);
    expect(block?.start.data).toBe('teleport-start');
    expect(block?.end.data).toBe('teleport-end');
    expect(block?.nodes).toHaveLength(1);
    expect(consumeTeleportBlock(target)).toBeNull();

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const orphanTarget = document.createElement('aside');
    orphanTarget.append(document.createComment('teleport-start'), document.createElement('b'));
    root.appendChild(orphanTarget);
    beginHydration(root);
    expect(consumeTeleportBlock(orphanTarget)).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('orphaned <!--teleport-start-->'));
  });

  it('adopts attributes only when normalized values differ', () => {
    const root = document.createElement('div');
    const node = document.createElement('span');
    node.setAttribute('class', 'alpha beta');
    node.style.color = 'red';
    root.appendChild(node);
    document.body.appendChild(root);

    adoptAttr(node, 'title', 'outside');
    expect(node.getAttribute('title')).toBe('outside');

    beginHydration(root);
    const setAttribute = vi.spyOn(node, 'setAttribute');
    adoptAttr(node, 'title', 'outside');
    adoptClass(node, 'beta alpha'); // same token set: no DOM write
    adoptStyle(node, { color: 'red' }); // CSSOM-equivalent: no DOM write
    expect(setAttribute).not.toHaveBeenCalled();

    adoptAttr(node, 'title', 'updated');
    adoptClass(node, ['gamma', 'delta']);
    adoptStyle(node, { color: 'blue', marginTop: '2px' });
    expect(node.getAttribute('title')).toBe('updated');
    expect(node.getAttribute('class')).toBe('gamma delta');
    expect(node.style.color).toBe('blue');
    expect(node.style.marginTop).toBe('2px');
  });

  it('restores hydration state around CSR fallback work', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div data-hk="0"></div>';
    document.body.appendChild(root);
    beginHydration(root);

    const node = document.createElement('p');
    expect(isHydrationNodeClaimed(node)).toBe(false);
    expect(claimHydrationNode(node)).toBe(node);
    expect(isNodeHydrated(node)).toBe(false);

    expect(getHydrationKey()).toBe('0');
    const fresh = runWithoutHydration(() => {
      expect(isHydrating()).toBe(false);
      return getRenderedElement('<em>csr</em>')();
    });
    expect(fresh.tagName).toBe('EM');
    expect(isHydrating()).toBe(true);
    expect(getHydrationKey()).toBe('1');

    markNodeHydrated(node);
    expect(isNodeHydrated(node)).toBe(true);
  });

  it('handles empty-text claims with claimUnmarkedNodes', () => {
    const emptyRoot = document.createElement('section');
    emptyRoot.appendChild(document.createElement('i'));
    document.body.appendChild(emptyRoot);
    beginHydration(emptyRoot);
    const claimed = claimUnmarkedNodes(emptyRoot, [
      document.createTextNode(''),
      document.createElement('i'),
    ]);
    expect(claimed).not.toBeNull();
    expect(claimed?.map((node) => node.textContent)).toEqual(['', '']);
  });

  it('rejects invalid backward claims and supports empty expected ranges', () => {
    const root = document.createElement('div');
    root.append(document.createElement('span'), document.createComment('server'));
    document.body.appendChild(root);
    beginHydration(root);

    expect(claimUnmarkedNodes(root, [])).toEqual([]);
    expect(claimUnmarkedNodes(root, [document.createElement('div')])).toBeNull();
    expect(claimUnmarkedNodes(root, [document.createComment('other')])).toBeNull();
    const foreignBefore = document.createComment('foreign');
    expect(claimUnmarkedNodes(root, [document.createElement('span')], foreignBefore)).toBeNull();
  });

  it('rejects backward hydration claims for missing, wrong-type, and wrong-text nodes', () => {
    const root = document.createElement('div');
    root.append(document.createTextNode('server'), document.createComment('server-end'));
    document.body.appendChild(root);
    beginHydration(root);

    expect(
      claimUnmarkedNodes(root, [
        document.createTextNode('client'),
        document.createTextNode('more'),
      ]),
    ).toBeNull();
    expect(claimUnmarkedNodes(root, [document.createElement('div')])).toBeNull();
    expect(claimUnmarkedNodes(root, [document.createComment('different')])).toBeNull();

    const emptyRoot = document.createElement('section');
    document.body.appendChild(emptyRoot);
    beginHydration(emptyRoot);
    expect(claimUnmarkedNodes(emptyRoot, [document.createTextNode('text')])).toBeNull();
  });

  it('covers missing hydration targets and non-browser factories', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(hydrate(() => null, '#does-not-exist')).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('target element not found'));

    const root = document.createElement('div');
    root.innerHTML = '<div data-hk="0">ready</div>';
    document.body.appendChild(root);
    const App = () => getRenderedElement('<div>ready</div>')();
    const app = hydrate(App, root);
    expect(root.firstElementChild?.textContent).toBe('ready');
    app?.unmount();

    vi.stubGlobal('window', undefined);
    expect(() => getRenderedElement('<div />')()).toThrow(
      'getRenderedElement called in non-browser environment',
    );
  });

  it('handles empty text and non-matching suffix checks during unmarked claiming', () => {
    const uParent = document.createElement('div');
    const uSpan = document.createElement('span');
    uParent.append(uSpan);
    beginHydration(uParent);
    const claimedEmpty = claimUnmarkedNodes(
      uParent,
      [document.createTextNode(''), document.createElement('span')],
      undefined,
    );
    expect(claimedEmpty).toHaveLength(2);
    expect(claimedEmpty?.[0].textContent).toBe('');
    expect(claimedEmpty?.[1]).toBe(uSpan);

    const tParent = document.createElement('div');
    tParent.append(document.createTextNode('abc'));
    expect(claimUnmarkedNodes(tParent, [document.createTextNode('xyz')], undefined)).toBeNull();
    endHydration();
  });

  it('handles adoptAttr null clearing and adoptStyle string/object/null comparisons', () => {
    const el = document.createElement('div');
    el.dataset.x = '1';
    adoptAttr(el, 'data-x', '1');
    expect(el.dataset.x).toBe('1');
    adoptAttr(el, 'data-x', null);
    expect(Object.hasOwn(el.dataset, 'x')).toBe(false);

    el.style.cssText = 'color: red;';
    adoptStyle(el, el.style.cssText);
    adoptStyle(el, 'color: red;');
    adoptStyle(el, { color: 'red', background: '' });
    expect(el.style.color).toBe('red');
    adoptStyle(el, 'color: blue;');
    expect(el.style.color).toBe('blue');
    adoptStyle(el, null);
    expect(el.style.color).toBe('');
    adoptStyle(el, { color: 'green' });
    expect(el.style.color).toBe('green');
    adoptStyle(el, { color: 'green', margin: '0px' });
    expect(el.style.margin).toBe('0px');
  });

  it('wires spread event listeners and captures snapshots during hydration', () => {
    const root = document.createElement('div');
    root.innerHTML = '<button data-hk="0" title="initial">Click</button>';
    document.body.appendChild(root);
    const btn = root.querySelector('button')!;
    const onClick = vi.fn();
    const spreadProps = reactive<Record<string, unknown>>({ title: 'initial', onClick });

    beginHydration(root);
    patchAttrHydrate(btn, SPREAD_NAME, undefined, spreadProps);
    endHydration();

    btn.click();
    expect(onClick).toHaveBeenCalledTimes(1);

    // Mutating the same reactive object reference after hydration should remove deleted attrs
    delete spreadProps.title;
    patchAttrHydrate(btn, SPREAD_NAME, spreadProps, spreadProps);
    expect(btn.getAttribute('title')).toBeNull();
    root.remove();
  });

  it('does not leave split text prefixes behind when claimUnmarkedNodes fails mid-window', () => {
    const root = document.createElement('div');
    const div = document.createElement('div');
    const text = document.createTextNode('foobar');
    root.append(div, text);
    document.body.appendChild(root);

    beginHydration(root);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const claimed = claimUnmarkedNodes(
      root,
      [document.createElement('span'), document.createTextNode('bar')],
      undefined,
    );
    endHydration();

    expect(claimed).toBeNull();
    expect(root.childNodes).toHaveLength(2);
    expect(root.childNodes[0]).toBe(div);
    expect(root.childNodes[1]).toBe(text);
    expect(text.textContent).toBe('foobar');
    warnSpy.mockRestore();
    root.remove();
  });
});
