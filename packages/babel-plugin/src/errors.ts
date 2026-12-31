/**
 * Compiler error definitions with typed error codes and source location metadata.
 */
import { isFunction } from '@estjs/shared';
import type * as t from '@babel/types';

export enum CompileErrorCode {
  WHOLE_TEXT_INVALID_CHILDREN = 'WHOLE_TEXT_INVALID_CHILDREN',
  UNSAFE_RAW_TEXT_TOKEN = 'UNSAFE_RAW_TEXT_TOKEN',
  TEXTAREA_BIND_WITH_CHILDREN = 'TEXTAREA_BIND_WITH_CHILDREN',
  DYNAMIC_SCRIPT_CHILDREN = 'DYNAMIC_SCRIPT_CHILDREN',
  VOID_TAG_CONTENT = 'VOID_TAG_CONTENT',
  INVALID_BIND_TARGET = 'INVALID_BIND_TARGET',
  UNKNOWN_BIND_MODIFIER = 'UNKNOWN_BIND_MODIFIER',
  INVALID_PROPS_REST_PATTERN = 'INVALID_PROPS_REST_PATTERN',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
}

export interface ErrorContext {
  tag?: string;
  bindName?: string;
  targetType?: string;
  modifier?: string;
  allowedModifiers?: string[];
  [key: string]: any;
}

export class CompileError extends Error {
  constructor(
    public readonly code: CompileErrorCode,
    message: string,
    public readonly node?: t.Node,
    public readonly suggestions?: string[],
  ) {
    super(message);
    this.name = 'CompileError';
    if (isFunction((Error as any).captureStackTrace)) {
      (Error as any).captureStackTrace(this, CompileError);
    }
  }

  get loc(): t.SourceLocation | null | undefined {
    return this.node?.loc;
  }

  toString(): string {
    let msg = `[${this.code}] ${this.message}`;
    if (this.loc?.start) {
      msg += ` (${this.loc.start.line}:${this.loc.start.column})`;
    }
    if (this.suggestions && this.suggestions.length > 0) {
      msg += '\n\nSuggestions:';
      for (const suggestion of this.suggestions) {
        msg += `\n  - ${suggestion}`;
      }
    }
    return msg;
  }
}

const ERROR_MESSAGES: Record<CompileErrorCode, (ctx: ErrorContext) => string> = {
  [CompileErrorCode.WHOLE_TEXT_INVALID_CHILDREN]: (ctx) =>
    `Only text and primitive expressions are supported inside <${ctx.tag}>. ` +
    `Complex JSX elements cannot be children of whole-text elements.`,
  [CompileErrorCode.UNSAFE_RAW_TEXT_TOKEN]: (ctx) =>
    `Unsafe </${ctx.tag}> token found in static <${ctx.tag}> text content. ` +
    `This could cause HTML injection vulnerabilities.`,
  [CompileErrorCode.TEXTAREA_BIND_WITH_CHILDREN]: () =>
    `<textarea> cannot combine bind:value with children because both write its text value. ` +
    `Use either bind:value or children, not both.`,
  [CompileErrorCode.DYNAMIC_SCRIPT_CHILDREN]: () =>
    `Dynamic <script> children are not supported because server execution and ` +
    `client template cloning cannot share a safe execution contract.`,
  [CompileErrorCode.VOID_TAG_CONTENT]: (ctx) =>
    `Void <${ctx.tag}> elements cannot render textContent or innerText.`,
  [CompileErrorCode.INVALID_BIND_TARGET]: (ctx) =>
    `bind:${ctx.bindName} target is ${ctx.targetType}. ` +
    `Two-way binding requires a writable identifier or member expression ` +
    `(e.g. \`bind:value={$text}\` or \`bind:value={form.name}\`).`,
  [CompileErrorCode.UNKNOWN_BIND_MODIFIER]: (ctx) =>
    `Unknown bind:${ctx.bindName} modifier "${ctx.modifier}". ` +
    `Allowed: ${ctx.allowedModifiers?.join(', ')}.`,
  [CompileErrorCode.INVALID_PROPS_REST_PATTERN]: () =>
    `Component prop rest patterns must bind to an identifier; nested rest patterns are not supported.`,
  [CompileErrorCode.INTERNAL_ERROR]: (ctx) => `Internal compiler error: ${ctx.message}`,
};

export function createCompileError(
  code: CompileErrorCode,
  context: ErrorContext = {},
  node?: t.Node,
  suggestions?: string[],
): CompileError {
  return new CompileError(code, ERROR_MESSAGES[code](context), node, suggestions);
}

export function throwCompileError(
  code: CompileErrorCode,
  context?: ErrorContext,
  node?: t.Node,
  suggestions?: string[],
): never {
  throw createCompileError(code, context, node, suggestions);
}

export const CompileErrors = {
  wholeTextInvalidChildren(tag: string, node?: t.Node): never {
    return throwCompileError(CompileErrorCode.WHOLE_TEXT_INVALID_CHILDREN, { tag }, node, [
      `Use only text nodes inside <${tag}>`,
      `Use template expressions for dynamic content: <${tag}>{value}</${tag}>`,
    ]);
  },
  unsafeRawTextToken(tag: string, node?: t.Node): never {
    return throwCompileError(CompileErrorCode.UNSAFE_RAW_TEXT_TOKEN, { tag }, node, [
      `Escape the closing tag in your content`,
      `Use a different approach that doesn't require embedding </${tag}>`,
    ]);
  },
  textareaBindWithChildren(node?: t.Node): never {
    return throwCompileError(CompileErrorCode.TEXTAREA_BIND_WITH_CHILDREN, {}, node, [
      `Remove the children and use bind:value only`,
      `Remove bind:value and set value via children`,
    ]);
  },
  dynamicScriptChildren(node?: t.Node): never {
    return throwCompileError(CompileErrorCode.DYNAMIC_SCRIPT_CHILDREN, {}, node, [
      `Move script content to a static <script> tag`,
      `Use a different approach to inject dynamic scripts`,
    ]);
  },
  voidTagContent(tag: string, node?: t.Node): never {
    return throwCompileError(CompileErrorCode.VOID_TAG_CONTENT, { tag }, node, [
      `Move the content to a non-void element`,
      `Remove textContent and innerText from <${tag}>`,
    ]);
  },
  invalidBindTarget(bindName: string, targetType: string, node?: t.Node): never {
    return throwCompileError(CompileErrorCode.INVALID_BIND_TARGET, { bindName, targetType }, node, [
      `Use a signal: bind:${bindName}={$value}`,
      `Use a member expression: bind:${bindName}={obj.prop}`,
    ]);
  },
  unknownBindModifier(
    bindName: string,
    modifier: string,
    allowedModifiers: string[],
    node?: t.Node,
  ): never {
    return throwCompileError(
      CompileErrorCode.UNKNOWN_BIND_MODIFIER,
      { bindName, modifier, allowedModifiers },
      node,
      allowedModifiers.map((m) => `Use {${m}: true} modifier`),
    );
  },
  invalidPropsRestPattern(node?: t.Node): never {
    return throwCompileError(CompileErrorCode.INVALID_PROPS_REST_PATTERN, {}, node);
  },
  internalError(message: string, node?: t.Node): never {
    return throwCompileError(CompileErrorCode.INTERNAL_ERROR, { message }, node);
  },
};
