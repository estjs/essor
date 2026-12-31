/**
 * Helpers shared by the client/hydrate and server generators.
 */
import * as t from '@babel/types';
import {
  escapeHTML,
  isBoolean,
  isBooleanAttr,
  isObject,
  propsToAttrMap,
  startsWith,
} from '@estjs/shared';
import type {
  CompileContext,
  IRDynamicProp,
  IRElement,
  IRNode,
  IRSpread,
  IRStaticProp,
} from '../types';

export type DynamicAnchorKind = 'comment' | 'element' | 'tail';

/** Tags whose content is text only; dynamic content is inserted as a whole. */
export const TEXT_ONLY_TAGS = new Set(['title', 'textarea', 'style']);

const ARITHMETIC_OPS = new Set([
  '-',
  '*',
  '/',
  '%',
  '**',
  '|',
  '&',
  '^',
  '<<',
  '>>',
  '>>>',
]);
const PRIMITIVE_UNARY_OPS = new Set(['!', '-', '+', '~', 'typeof', 'void']);

/**
 * Strictly syntax-guaranteed primitive text/number expressions (never guesses
 * mutable JS variables or `$`-signal types).
 */
export function isPureTextExpression(expr: t.Expression): boolean {
  if (
    t.isStringLiteral(expr) ||
    t.isNumericLiteral(expr) ||
    t.isBigIntLiteral(expr) ||
    t.isNullLiteral(expr) ||
    t.isBooleanLiteral(expr) ||
    t.isTemplateLiteral(expr)
  ) {
    return true;
  }
  if (t.isUnaryExpression(expr)) return PRIMITIVE_UNARY_OPS.has(expr.operator);
  if (t.isBinaryExpression(expr)) {
    if (ARITHMETIC_OPS.has(expr.operator)) return true;
    if (
      expr.operator === '+' &&
      (t.isStringLiteral(expr.left) ||
        t.isTemplateLiteral(expr.left) ||
        t.isStringLiteral(expr.right) ||
        t.isTemplateLiteral(expr.right))
    ) {
      return true;
    }
    return false;
  }
  if (t.isConditionalExpression(expr)) {
    return isPureTextExpression(expr.consequent) && isPureTextExpression(expr.alternate);
  }
  return false;
}

/**
 * Returns element children when the element is guaranteed by HTML spec
 * (`<title>`, `<textarea>`, `<style>`) or JS syntax (e.g. template literals)
 * to contain only pure text with at least one dynamic expression.
 */
export function getPureTextChildren(element: IRElement): IRNode[] | null {
  const hasDynamic = element.children.some((c) => c.type === 'expression');
  if (!hasDynamic) return null;
  if (TEXT_ONLY_TAGS.has(element.tag)) return element.children;
  if (
    element.children.every(
      (c) => c.type === 'text' || (c.type === 'expression' && isPureTextExpression(c.node)),
    )
  ) {
    return element.children;
  }
  return null;
}

/** Serialize static attributes for a template open tag. */
export function serializeStaticAttrs(
  props: IRStaticProp[],
  skip?: (name: string) => boolean,
): string {
  const merged: Array<{ name: string; value: string | boolean }> = [];
  const mergedIndexByName = new Map<string, number>();
  let classValue: string | undefined;

  for (const prop of props) {
    if (prop.isOverridden || skip?.(prop.name)) continue;
    const rawVal = prop.value;
    let val: string | boolean;
    if (t.isStringLiteral(rawVal)) val = rawVal.value;
    else if (t.isNumericLiteral(rawVal)) val = String(rawVal.value);
    else if (t.isBooleanLiteral(rawVal)) val = rawVal.value;
    else continue;

    const name = propsToAttrMap[prop.name] ?? prop.name;
    if (name === 'class') {
      classValue = classValue ? `${classValue} ${val}` : String(val);
      continue;
    }

    const existing = mergedIndexByName.get(name);
    if (existing !== undefined) {
      merged[existing] = { name, value: val };
    } else {
      mergedIndexByName.set(name, merged.length);
      merged.push({ name, value: val });
    }
  }

  if (classValue !== undefined) {
    merged.unshift({ name: 'class', value: classValue });
  }

  let out = '';
  for (const attr of merged) {
    const { name, value } = attr;
    if (isBoolean(value)) {
      if (startsWith(name, 'aria-') || startsWith(name, 'data-')) {
        out += ` ${name}="${value}"`;
      } else if (isBooleanAttr(name)) {
        if (value) out += ` ${name}`;
      } else {
        out += value ? ` ${name}` : ` ${name}="false"`;
      }
    } else {
      out += ` ${name}="${escapeHTML(value)}"`;
    }
  }
  return out;
}

/** Object key for a prop name: identifier when valid, string literal otherwise. */
export function propKey(name: string): t.Identifier | t.StringLiteral {
  return /^[a-z_$][\w$]*$/i.test(name) && name !== '__proto__'
    ? t.identifier(name)
    : t.stringLiteral(name);
}

/** Expression referencing a component tag (`Foo`, `Foo.Bar`, or a builtin import). */
export function componentReference(ir: IRElement, ctx: CompileContext): t.Expression {
  if (ir.importName) return ctx.imports.get(ir.importName);
  const parts = ir.tag.split('.');
  let expr: t.Expression = t.identifier(parts[0]);
  for (let i = 1; i < parts.length; i++) {
    expr = t.memberExpression(expr, t.identifier(parts[i]));
  }
  return expr;
}

/** Last non-overridden value for an attribute name (static or dynamic). */
export function winningAttr(ir: IRElement, name: string): t.Expression | null {
  let winner: { order: number; value: t.Expression } | null = null;
  for (const prop of [...ir.props.static, ...ir.props.dynamic]) {
    if (prop.name !== name) continue;
    if (!winner || prop.order > winner.order) winner = { order: prop.order, value: prop.value };
  }
  return winner ? (t.cloneNode(winner.value, true) as t.Expression) : null;
}

export function isDynamicChild(node: IRNode): boolean {
  if (node.type === 'expression') return true;
  if (node.type === 'element') return node.isComponent;
  return false;
}

export function hasDynamicBoundary(children: IRNode[], index: number): boolean {
  const prev = children[index - 1];
  const next = children[index + 1];
  return prev?.type === 'text' || next != null || (prev != null && isDynamicChild(prev));
}

export function getDynamicAnchorKind(
  children: IRNode[],
  index: number,
): DynamicAnchorKind {
  return hasDynamicBoundary(children, index) ? 'comment' : 'tail';
}

export interface ComponentPropsOptions {
  dynamicPropsAsGetters: boolean;
  forceStringLiteralKeys?: boolean;
  renderedChildren?: t.Expression[];
  childrenAsSingleFn?: boolean;
  ctx: CompileContext;
}

/** Shared component props builder used by both client and server generators. */
export function buildComponentProps(node: IRElement, options: ComponentPropsOptions): t.Expression {
  const {
    dynamicPropsAsGetters,
    forceStringLiteralKeys,
    renderedChildren = [],
    childrenAsSingleFn = false,
  } = options;

  type OrderedPart =
    | {
        type: 'prop';
        kind: 'static' | 'dynamic';
        order: number;
        sequence: number;
        prop: IRStaticProp | IRDynamicProp;
      }
    | { type: 'spread'; order: number; sequence: number; spread: IRSpread };

  const ordered: OrderedPart[] = [
    ...node.props.static.map((p, sequence) => ({
      type: 'prop' as const,
      kind: 'static' as const,
      order: p.order,
      sequence,
      prop: p,
    })),
    ...node.props.dynamic.map((p, sequence) => ({
      type: 'prop' as const,
      kind: 'dynamic' as const,
      order: p.order,
      sequence,
      prop: p,
    })),
    ...node.props.spreads.map((s, sequence) => ({
      type: 'spread' as const,
      order: s.order,
      sequence,
      spread: s,
    })),
  ].sort((a, b) => a.order - b.order || a.sequence - b.sequence);

  const createKey = (name: string): t.Identifier | t.StringLiteral =>
    forceStringLiteralKeys || !t.isValidIdentifier(name)
      ? t.stringLiteral(name)
      : t.identifier(name);

  const createPropNode = (
    prop: IRStaticProp | IRDynamicProp,
    kind: 'static' | 'dynamic',
  ): t.ObjectMember => {
    const key = createKey(prop.name);
    const val =
      'value' in prop && isObject(prop.value) && 'type' in prop.value
        ? (prop.value as t.Expression)
        : (prop as IRDynamicProp).value;

    if (
      dynamicPropsAsGetters &&
      kind === 'dynamic' &&
      !startsWith(prop.name, 'on') &&
      !t.isArrowFunctionExpression(val) &&
      !t.isFunctionExpression(val)
    ) {
      return t.objectMethod(
        'get',
        key,
        [],
        t.blockStatement([t.returnStatement(t.cloneNode(val, true))]),
        false,
        false,
      );
    }
    return t.objectProperty(key, t.cloneNode(val, true));
  };

  const parts: t.Expression[] = [];
  let currentGroup: t.ObjectMember[] = [];

  const flush = (): void => {
    if (currentGroup.length > 0) {
      parts.push(t.objectExpression(currentGroup));
      currentGroup = [];
    }
  };

  for (const entry of ordered) {
    if (entry.type === 'spread') {
      flush();
      parts.push(t.cloneNode(entry.spread.value, true));
    } else {
      currentGroup.push(createPropNode(entry.prop, entry.kind));
    }
  }

  if (renderedChildren.length > 0) {
    const key = createKey('children');
    const singleFn =
      renderedChildren.length === 1 &&
      (childrenAsSingleFn ||
        t.isArrowFunctionExpression(renderedChildren[0]) ||
        t.isFunctionExpression(renderedChildren[0]));
    const childrenVal = singleFn ? renderedChildren[0] : t.arrayExpression(renderedChildren);
    const allStaticChildren = renderedChildren.every(
      (c) =>
        t.isStringLiteral(c) ||
        t.isNumericLiteral(c) ||
        t.isBooleanLiteral(c) ||
        t.isNullLiteral(c),
    );
    if (dynamicPropsAsGetters && !singleFn && !allStaticChildren) {
      currentGroup.push(
        t.objectMethod(
          'get',
          key,
          [],
          t.blockStatement([t.returnStatement(childrenVal)]),
          false,
          false,
        ),
      );
    } else {
      currentGroup.push(t.objectProperty(key, childrenVal));
    }
  }

  flush();

  if (parts.length === 0) return t.objectExpression([]);
  if (parts.length === 1) return parts[0];
  const hasGetter = parts.some(
    (part) =>
      t.isObjectExpression(part) &&
      part.properties.some((p) => t.isObjectMethod(p) && p.kind === 'get'),
  );
  if (hasGetter) {
    const getOwnPropDescs = (expr: t.Expression) =>
      t.callExpression(
        t.memberExpression(t.identifier('Object'), t.identifier('getOwnPropertyDescriptors')),
        [expr],
      );
    return t.callExpression(
      t.memberExpression(t.identifier('Object'), t.identifier('defineProperties')),
      [
        t.objectExpression([]),
        t.callExpression(
          t.memberExpression(t.identifier('Object'), t.identifier('assign')),
          parts.map(getOwnPropDescs),
        ),
      ],
    );
  }
  return t.callExpression(t.memberExpression(t.identifier('Object'), t.identifier('assign')), [
    t.objectExpression([]),
    ...parts,
  ]);
}
