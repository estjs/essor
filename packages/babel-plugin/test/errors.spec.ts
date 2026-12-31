import * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import {
  CompileError,
  CompileErrorCode,
  CompileErrors,
  createCompileError,
  throwCompileError,
} from '../src/errors';

function captureCompileError(action: () => never): CompileError {
  try {
    action();
  } catch (error) {
    if (error instanceof CompileError) return error;
    throw error;
  }
  throw new Error('Expected a CompileError to be thrown');
}

describe('babel compiler diagnostics', () => {
  it('interpolates every error code and preserves optional node metadata', () => {
    const node = t.identifier('value');
    node.loc = {
      start: { line: 4, column: 2, index: 30 },
      end: { line: 4, column: 7, index: 35 },
      filename: 'view.tsx',
      identifierName: 'value',
    };
    const cases: Array<[CompileErrorCode, Record<string, unknown>, string]> = [
      [CompileErrorCode.WHOLE_TEXT_INVALID_CHILDREN, { tag: 'title' }, '<title>'],
      [CompileErrorCode.UNSAFE_RAW_TEXT_TOKEN, { tag: 'script' }, 'Unsafe </script>'],
      [CompileErrorCode.TEXTAREA_BIND_WITH_CHILDREN, {}, '<textarea>'],
      [CompileErrorCode.DYNAMIC_SCRIPT_CHILDREN, {}, 'Dynamic <script>'],
      [CompileErrorCode.VOID_TAG_CONTENT, { tag: 'img' }, 'Void <img>'],
      [
        CompileErrorCode.INVALID_BIND_TARGET,
        { bindName: 'value', targetType: 'call' },
        'bind:value',
      ],
      [
        CompileErrorCode.UNKNOWN_BIND_MODIFIER,
        { bindName: 'value', modifier: 'fast', allowedModifiers: ['lazy', 'number'] },
        'lazy, number',
      ],
      [CompileErrorCode.INVALID_PROPS_REST_PATTERN, {}, 'must bind to an identifier'],
      [CompileErrorCode.INTERNAL_ERROR, { message: 'unexpected state' }, 'unexpected state'],
    ];

    for (const [code, context, message] of cases) {
      const error = createCompileError(code, context, node);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('CompileError');
      expect(error.code).toBe(code);
      expect(error.message).toContain(message);
      expect(error.loc).toBe(node.loc);
    }
  });

  it('formats source positions and suggestions and throws typed errors', () => {
    const node = t.identifier('value');
    node.loc = {
      start: { line: 2, column: 3, index: 6 },
      end: { line: 2, column: 8, index: 11 },
      filename: 'view.tsx',
      identifierName: 'value',
    };
    const error = createCompileError(CompileErrorCode.INTERNAL_ERROR, { message: 'broken' }, node, [
      'Check the transform',
      'Retry compilation',
    ]);
    expect(error.toString()).toBe(
      '[INTERNAL_ERROR] Internal compiler error: broken (2:3)\n\nSuggestions:\n  - Check the transform\n  - Retry compilation',
    );
    expect(error.loc).toBe(node.loc);

    const withoutDetails = new CompileError(CompileErrorCode.INTERNAL_ERROR, 'plain');
    expect(withoutDetails.loc).toBeUndefined();
    expect(withoutDetails.toString()).toBe('[INTERNAL_ERROR] plain');
    expect(() => throwCompileError(CompileErrorCode.INTERNAL_ERROR, { message: 'thrown' })).toThrow(
      CompileError,
    );
  });

  it('routes convenience helpers to codes, messages, and tailored suggestions', () => {
    const cases: Array<[() => never, CompileErrorCode, string]> = [
      [
        () => CompileErrors.wholeTextInvalidChildren('title'),
        CompileErrorCode.WHOLE_TEXT_INVALID_CHILDREN,
        '<title>',
      ],
      [
        () => CompileErrors.unsafeRawTextToken('script'),
        CompileErrorCode.UNSAFE_RAW_TEXT_TOKEN,
        '</script>',
      ],
      [
        () => CompileErrors.textareaBindWithChildren(),
        CompileErrorCode.TEXTAREA_BIND_WITH_CHILDREN,
        'bind:value',
      ],
      [
        () => CompileErrors.dynamicScriptChildren(),
        CompileErrorCode.DYNAMIC_SCRIPT_CHILDREN,
        'Dynamic <script>',
      ],
      [() => CompileErrors.voidTagContent('img'), CompileErrorCode.VOID_TAG_CONTENT, '<img>'],
      [
        () => CompileErrors.invalidBindTarget('value', 'call'),
        CompileErrorCode.INVALID_BIND_TARGET,
        'call',
      ],
      [
        () => CompileErrors.unknownBindModifier('value', 'fast', ['lazy', 'number']),
        CompileErrorCode.UNKNOWN_BIND_MODIFIER,
        'lazy, number',
      ],
      [
        () => CompileErrors.invalidPropsRestPattern(),
        CompileErrorCode.INVALID_PROPS_REST_PATTERN,
        'identifier',
      ],
      [
        () => CompileErrors.internalError('bad state'),
        CompileErrorCode.INTERNAL_ERROR,
        'bad state',
      ],
    ];

    for (const [action, code, message] of cases) {
      const error = captureCompileError(action);
      expect(error.code).toBe(code);
      expect(error.message).toContain(message);
      if (
        code === CompileErrorCode.INVALID_PROPS_REST_PATTERN ||
        code === CompileErrorCode.INTERNAL_ERROR
      ) {
        expect(error.suggestions).toBeUndefined();
      } else {
        expect(error.suggestions?.length).toBeGreaterThan(0);
      }
    }
  });
});
