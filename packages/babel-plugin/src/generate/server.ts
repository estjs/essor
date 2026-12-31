/**
 * Server (SSR) code generation.
 *
 * Every native element tree is serialized into one string-template array and
 * rendered with `ssr(template, ...values)`. Mixed/multi-child dynamic slots
 * are bracketed by Solid 1 `<!--$-->…<!--/-->` markers; sole dynamic children
 * omit markers entirely.
 */
import * as t from '@babel/types';
import { SLOT_CLOSE, SLOT_OPEN, isSelfClosingTag } from '@estjs/shared';
import { unwrapBindTuple } from '../bind';
import { escapeWholeText, isWholeTextTag, serializeStaticWholeText } from '../text';
import {
  TEXT_ONLY_TAGS,
  buildComponentProps,
  componentReference,
  hasDynamicBoundary,
  serializeStaticAttrs,
  winningAttr,
} from './shared';
import type {
  CompileContext,
  IRBind,
  IRDynamicProp,
  IRElement,
  IRNode,
  IRSpread,
} from '../types';

const RAW_TEXT_TAGS = new Set(['script', 'style']);

/** Accumulates template string parts and interleaved runtime values. */
interface Buffer {
  parts: string[];
  values: t.Expression[];
  current: string;
}

/** Per-root state shared while serializing one element tree. */
interface RenderState {
  ctx: CompileContext;
  buffer: Buffer;
  /** Identifier holding the enclosing `<select bind:value>` value, if any. */
  selectValue: t.Expression | null;
  /** Set once a select binding needs the value captured in an IIFE. */
  captured: Array<{ id: t.Identifier; value: t.Expression }>;
  /** Index of the dynamic slot anchored to the next element sibling. */
  pendingAnchorIndex?: number;
  /** Compile-time hydration key identifier (bypasses runtime injectHydrationKeys). */
  hkId: t.Identifier | null;
  hkRefs: number;
  /** True when inside an ordinary `<select>` without `bind:value` or spread. */
  inUnboundSelect: boolean;
}

export function generateServer(ir: IRNode, ctx: CompileContext): t.Expression {
  switch (ir.type) {
    case 'element':
      return ir.isComponent ? generateServerComponent(ir, ctx) : generateServerElement(ir, ctx);
    case 'fragment':
      if (ir.children.length === 1) return generateServer(ir.children[0], ctx);
      return t.arrayExpression(ir.children.map((child) => generateServer(child, ctx)));
    case 'text':
      return t.stringLiteral(ir.value);
    case 'expression':
      return ir.node;
  }
}

// ===== Elements =====

function generateServerElement(
  ir: IRElement,
  ctx: CompileContext,
  withHydrationKey = true,
  staticIndex?: number,
  options: { selectValue?: t.Identifier | t.Expression | null } = {},
): t.Expression {
  const hkId = withHydrationKey ? ctx.uids.generate('hk$') : null;
  const state: RenderState = {
    ctx,
    buffer: { parts: [], values: [], current: '' },
    selectValue: options.selectValue ?? null,
    captured: [],
    pendingAnchorIndex: staticIndex,
    hkId,
    hkRefs: 0,
    inUnboundSelect: false,
  };
  appendElement(ir, state, withHydrationKey);
  state.buffer.parts.push(state.buffer.current);

  const templateId = t.identifier(ctx.templates.add(state.buffer.parts));
  const ssr = ctx.imports.get('ssr');

  if (!hkId && state.captured.length === 0) {
    return t.callExpression(ssr, [templateId, ...state.buffer.values]);
  }

  const getKeyCall = () => t.callExpression(ctx.imports.get('getHydrationKey'), []);
  if (state.captured.length === 0 && hkId && state.hkRefs === 1) {
    const values = state.buffer.values.map((v) =>
      t.isIdentifier(v) && v.name === hkId.name ? getKeyCall() : v,
    );
    return t.callExpression(ssr, [templateId, ...values]);
  }

  const params = hkId
    ? [hkId, ...state.captured.map((c) => c.id)]
    : state.captured.map((c) => c.id);
  const args = hkId
    ? [getKeyCall(), ...state.captured.map((c) => c.value)]
    : state.captured.map((c) => c.value);
  return t.callExpression(
    t.arrowFunctionExpression(params, t.callExpression(ssr, [templateId, ...state.buffer.values])),
    args,
  );
}

function pushValue(buffer: Buffer, value: t.Expression): void {
  buffer.parts.push(buffer.current);
  buffer.current = '';
  buffer.values.push(value);
}

function pushHkRef(state: RenderState): void {
  state.hkRefs++;
  pushValue(state.buffer, t.cloneNode(state.hkId!));
}

function appendElement(node: IRElement, state: RenderState, injectRootHk = false): void {
  const { ctx, buffer } = state;
  const selectBind =
    node.tag === 'select' ? node.props.binds.find((b) => b.name === 'value') : undefined;
  const textareaBind =
    node.tag === 'textarea' ? node.props.binds.find((b) => b.name === 'value') : undefined;
  const boundNames = new Set(node.props.binds.map((b) => b.name));
  const inSelectedOption = node.tag === 'option' && state.selectValue !== null;
  const hasExplicitSelected =
    node.props.static.some((prop) => prop.name === 'selected') ||
    node.props.dynamic.some((prop) => prop.name === 'selected');
  const ambientSelectedOption =
    node.tag === 'option' &&
    state.selectValue === null &&
    !state.inUnboundSelect &&
    !hasExplicitSelected &&
    node.props.spreads.length === 0;

  // Cache unwrapped bind tuples to avoid redundant calls
  const selectBindTuple = selectBind ? unwrapBindTuple(selectBind.value, 'value') : null;
  const textareaBindTuple = textareaBind ? unwrapBindTuple(textareaBind.value, 'value') : null;

  buffer.current += `<${node.tag}`;

  const attrOperations: Array<
    | { kind: 'attr'; order: number; prop: IRDynamicProp }
    | { kind: 'spread'; order: number; spread: IRSpread }
    | { kind: 'bind'; order: number; bind: IRBind }
  > = [
    ...node.props.dynamic.map((p) => ({ kind: 'attr' as const, order: p.order, prop: p })),
    ...node.props.spreads.map((s) => ({ kind: 'spread' as const, order: s.order, spread: s })),
    ...node.props.binds.map((b) => ({ kind: 'bind' as const, order: b.order, bind: b })),
  ].sort((a, b) => a.order - b.order);

  for (const op of attrOperations) {
    if (op.kind === 'attr') {
      const prop = op.prop;
      if (prop.isOverridden) continue;
      if (prop.name === 'textContent') continue;
      if (node.tag === 'textarea' && prop.name === 'value') continue;
      if ((inSelectedOption || ambientSelectedOption) && prop.name === 'selected') continue;
      if (boundNames.has(prop.name) && (prop.name === 'value' || prop.name === 'checked')) continue;

      if (prop.name === 'class' || prop.name === 'className') {
        pushValue(buffer, t.callExpression(ctx.imports.get('ssrClass'), [prop.value]));
      } else if (prop.name === 'style') {
        pushValue(buffer, t.callExpression(ctx.imports.get('ssrStyle'), [prop.value]));
      } else {
        pushValue(
          buffer,
          t.callExpression(ctx.imports.get('ssrAttr'), [t.stringLiteral(prop.name), prop.value]),
        );
      }
    } else if (op.kind === 'spread') {
      pushValue(buffer, t.callExpression(ctx.imports.get('ssrSpread'), [op.spread.value]));
    } else {
      if (op.bind === selectBind || op.bind === textareaBind) continue;
      pushValue(buffer, serverBind(node, op.bind, ctx));
    }
  }

  if (inSelectedOption || ambientSelectedOption) {
    const optionValue = optionValueExpression(node);
    if (optionValue) {
      pushValue(
        buffer,
        t.callExpression(ctx.imports.get('ssrSelected'), [
          inSelectedOption
            ? t.cloneNode(state.selectValue!)
            : t.callExpression(ctx.imports.get('getSSRSelectValue'), []),
          optionValue,
        ]),
      );
    }
  }

  buffer.current += serializeStaticAttrs(node.props.static, (name) => {
    if (name === 'textContent') return true;
    if ((inSelectedOption || ambientSelectedOption) && name === 'selected') return true;
    // A bind owns the rendered value/checked state.
    return boundNames.has(name) && (name === 'value' || name === 'checked');
  });

  if (injectRootHk && state.hkId) {
    buffer.current += ' data-hk="';
    pushHkRef(state);
    buffer.current = '"';
  }

  const textContent = node.props.dynamic.find((p) => p.name === 'textContent' && !p.isOverridden);
  if (isSelfClosingTag(node.tag) && !textContent) {
    buffer.current += ' />';
    return;
  }
  buffer.current += '>';

  if (TEXT_ONLY_TAGS.has(node.tag) && node.children.some((c) => c.type === 'expression')) {
    const values = node.children.map((child) => {
      if (child.type === 'text') return t.stringLiteral(child.value);
      if (child.type === 'expression') return t.cloneNode(child.node, true);
      return t.stringLiteral('');
    });
    pushValue(
      buffer,
      t.callExpression(ctx.imports.get('ssrTextContent'), [
        t.stringLiteral(node.tag),
        t.arrayExpression(values),
      ]),
    );
  } else if (textContent) {
    pushValue(
      buffer,
      t.callExpression(ctx.imports.get('ssrTextContentValue'), [textContent.value]),
    );
  } else if (
    textareaBind ||
    (node.tag === 'textarea' && node.props.dynamic.some((p) => p.name === 'value'))
  ) {
    const value = textareaBindTuple
      ? textareaBindTuple.value
      : node.props.dynamic.find((p) => p.name === 'value')!.value;
    pushValue(
      buffer,
      t.callExpression(ctx.imports.get('ssrTextValue'), [t.cloneNode(value, true)]),
    );
  } else if (selectBind) {
    const id = ctx.uids.generate('bindValue');
    state.captured.push({ id, value: t.cloneNode(selectBindTuple!.value, true) });
    const outer = state.selectValue;
    const outerUnbound = state.inUnboundSelect;
    state.selectValue = id;
    state.inUnboundSelect = false;
    appendChildren(node, state);
    state.selectValue = outer;
    state.inUnboundSelect = outerUnbound;
  } else if (node.tag === 'select' && node.props.spreads.length === 0) {
    const outerUnbound = state.inUnboundSelect;
    state.inUnboundSelect = true;
    appendChildren(node, state);
    state.inUnboundSelect = outerUnbound;
  } else {
    appendChildren(node, state);
  }

  buffer.current += `</${node.tag}>`;
}

function withSelectValue(state: RenderState, expression: t.Expression): t.Expression {
  if (state.selectValue === null) return expression;
  return t.callExpression(state.ctx.imports.get('withSSRSelectValue'), [
    t.cloneNode(state.selectValue, true),
    t.arrowFunctionExpression([], expression),
  ]);
}

function appendChildren(node: IRElement, state: RenderState): void {
  const { ctx, buffer } = state;
  const raw = RAW_TEXT_TAGS.has(node.tag);

  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (child.type === 'text') {
      buffer.current += isWholeTextTag(node.tag)
        ? serializeStaticWholeText(node.tag, child.value)
        : raw
          ? child.value
          : escapeWholeText(child.value);
    } else if (child.type === 'expression') {
      const marked = hasDynamicBoundary(node.children, i);
      if (marked) buffer.current += SLOT_OPEN;
      const expression = serverExpression(child.node, ctx);
      pushValue(buffer, withSelectValue(state, expression));
      if (marked) buffer.current = SLOT_CLOSE;
    } else if (child.type === 'element') {
      if (child.isComponent) {
        const marked = hasDynamicBoundary(node.children, i);
        if (marked) buffer.current += SLOT_OPEN;
        pushValue(buffer, withSelectValue(state, generateServerComponent(child, ctx)));
        if (marked) buffer.current = SLOT_CLOSE;
      } else {
        const staticHTML = buildStaticServerHTML(
          child,
          state.selectValue !== null || !state.inUnboundSelect,
        );
        if (staticHTML !== null) {
          buffer.current += staticHTML;
        } else {
          appendElement(child, state);
        }
      }
    } else if (child.type === 'fragment') {
      for (const inner of child.children) appendChildren({ ...node, children: [inner] }, state);
    }
  }
}

function buildStaticServerHTML(node: IRElement, hasSelectBinding: boolean): string | null {
  const { props, children } = node;

  if (
    props.binds.length > 0 ||
    props.dynamic.length > 0 ||
    props.spreads.length > 0 ||
    node.isComponent ||
    (hasSelectBinding && node.tag === 'option')
  ) {
    return null;
  }

  const attrs = serializeStaticAttrs(props.static);
  if (isSelfClosingTag(node.tag)) {
    return `<${node.tag}${attrs} />`;
  }

  let html = `<${node.tag}${attrs}>`;
  if (isWholeTextTag(node.tag)) {
    if (children.some((c) => c.type !== 'text')) return null;
    const text = children.map((c) => (c.type === 'text' ? c.value : '')).join('');
    return `${html}${serializeStaticWholeText(node.tag, text)}</${node.tag}>`;
  }

  for (const child of children) {
    if (child.type === 'text') {
      html += escapeWholeText(child.value);
    } else if (child.type === 'element') {
      const nested = buildStaticServerHTML(child, hasSelectBinding);
      if (nested === null) return null;
      html += nested;
    } else {
      return null;
    }
  }
  html += `</${node.tag}>`;
  return html;
}

/**
 * Dynamic child values are escaped by `escape()` at runtime. `cond && <jsx/>`
 * is left as is: its right side is already a compiled SSR node and a falsy
 * left side renders nothing through the slot anyway.
 */
function isSSRNodeOrEmptyBranch(node: t.Expression): boolean {
  return (
    t.isJSXElement(node) ||
    t.isJSXFragment(node) ||
    t.isNullLiteral(node) ||
    t.isBooleanLiteral(node, { value: false }) ||
    t.isIdentifier(node, { name: 'undefined' })
  );
}

function serverExpression(expr: t.Expression, ctx: CompileContext): t.Expression {
  if (
    t.isLogicalExpression(expr) &&
    expr.operator === '&&' &&
    (t.isJSXElement(expr.right) || t.isJSXFragment(expr.right))
  ) {
    return expr;
  }
  if (
    t.isConditionalExpression(expr) &&
    isSSRNodeOrEmptyBranch(expr.consequent) &&
    isSSRNodeOrEmptyBranch(expr.alternate)
  ) {
    return expr;
  }
  return t.callExpression(ctx.imports.get('escape'), [expr]);
}

// ===== Binds =====

function bindContext(node: IRElement): t.ObjectExpression | null {
  if (node.tag !== 'input') return null;
  const props = [t.objectProperty(t.identifier('tag'), t.stringLiteral('input'))];
  const type = winningAttr(node, 'type');
  if (type) props.push(t.objectProperty(t.identifier('type'), type));
  return t.objectExpression(props);
}

function serverBind(node: IRElement, bind: IRBind, ctx: CompileContext): t.Expression {
  const { value, modifiers } = unwrapBindTuple(bind.value, bind.name);
  const args: t.Expression[] = [t.stringLiteral(bind.name), t.cloneNode(value, true)];
  const ownValue = bind.name === 'checked' ? winningAttr(node, 'value') : null;
  const context = bindContext(node);

  if (modifiers || ownValue || context) {
    args.push(modifiers ? t.cloneNode(modifiers, true) : t.identifier('undefined'));
  }
  if (ownValue || context) args.push(ownValue ?? t.identifier('undefined'));
  if (context) args.push(context);
  return t.callExpression(ctx.imports.get('ssrBind'), args);
}

/** `<option value>` or, lacking one, its static text content. */
function optionValueExpression(node: IRElement): t.Expression | null {
  const attr = winningAttr(node, 'value');
  if (attr) return attr;
  if (node.children.every((child) => child.type === 'text')) {
    return t.stringLiteral(
      node.children.map((child) => (child.type === 'text' ? child.value : '')).join(''),
    );
  }
  return null;
}

const LIST_CHILD_BUILTINS = new Set(['For', 'Index', 'TransitionGroup']);

function generateServerComponent(ir: IRElement, ctx: CompileContext): t.Expression {
  const isListBuiltin = ir.importName != null && LIST_CHILD_BUILTINS.has(ir.importName);
  const renderedChildren = ir.children.map((child) => {
    const expr = generateServer(child, ctx);
    if (!isListBuiltin && (child.type === 'element' || child.type === 'fragment')) {
      return t.arrowFunctionExpression([], expr);
    }
    return expr;
  });

  const props = buildComponentProps(ir, {
    dynamicPropsAsGetters: false,
    forceStringLiteralKeys: !isListBuiltin,
    renderedChildren,
    childrenAsSingleFn: isListBuiltin,
    ctx,
  });

  const ssrComponent = ctx.imports.get('ssrComponent');
  const component = componentReference(ir, ctx);
  return t.callExpression(ssrComponent, [component, props]);
}
