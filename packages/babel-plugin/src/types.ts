/**
 * Core Types - IR and Context definitions
 */
import type * as t from '@babel/types';

export type CompileMode = 'client' | 'server' | 'hydrate';

export interface PluginOptions {
  mode?: CompileMode;
  signalPrefix?: string;
  hmr?: boolean;
  omitClosingTags?: boolean;
}

export type IRNode = IRElement | IRFragment | IRText | IRExpression;

export interface IRStaticProp {
  name: string;
  value: t.StringLiteral | t.NumericLiteral | t.BooleanLiteral | t.NullLiteral | t.Identifier;
  order: number;
  isOverridden?: boolean;
}

export interface IRDynamicProp {
  name: string;
  value: t.Expression;
  order: number;
  isOverridden?: boolean;
}

export interface IREvent {
  name: string;
  handler: t.Expression;
  order: number;
}

export interface IRRef {
  value: t.Expression;
  order: number;
}

export interface IRSpread {
  value: t.Expression;
  order: number;
}

export interface IRBind {
  name: string;
  value: t.Expression;
  order: number;
}

export interface IRProps {
  static: IRStaticProp[];
  dynamic: IRDynamicProp[];
  events: IREvent[];
  ref: IRRef | null;
  spreads: IRSpread[];
  binds: IRBind[];
}

export interface IRElement {
  type: 'element';
  tag: string;
  props: IRProps;
  children: IRNode[];
  isSVG: boolean;
  isComponent: boolean;
  isDynamic: boolean;
  importName?: string;
}

export interface IRFragment {
  type: 'fragment';
  children: IRNode[];
}

export interface IRText {
  type: 'text';
  value: string;
  isStatic: true;
}

export interface IRExpression {
  type: 'expression';
  node: t.Expression;
}

export interface CompileContext {
  filename: string;
  mode: CompileMode;
  options: PluginOptions;
  programPath: any;
  imports: ImportRegistry;
  templates: TemplateRegistry;
  uids: UIDGenerator;
  delegatedEvents?: Set<string>;
}

export interface ImportRegistry {
  get(name: string): t.Identifier;
  has(name: string): boolean;
  getAll(): Map<string, t.Identifier>;
}

export interface TemplateRegistry {
  register(html: string, isSVG: boolean): t.Identifier;
  add(parts: string[]): string;
  getAll(): Array<{ id: t.Identifier; html: string; svg: boolean }>;
  getAllArrays(): Array<{ id: string; parts: string[] }>;
}

export interface UIDGenerator {
  generate(base: string): t.Identifier;
}
