/**
 * Babel plugin entrypoint (`babel-plugin-essor`).
 *
 * Pipeline order per file:
 * 1. `transformSignals` — rewrites `$`-prefixed bindings to `signal`/`shallowSignal`/`reactive`
 * 2. `transformProps` — rewrites destructured component props to reactive getters (JSX files only)
 * 3. `transformMapToFor` — converts `arr.map(fn)` inside JSX into `<For>` (JSX files only)
 * 4. `transformHMR` — instruments component factories for state-preserving HMR when enabled
 * 5. `parseJSX` + `generateClient`/`generateServer` — compiles JSX trees to fine-grained DOM or SSR
 * 6. `emitArtifacts` — hoists templates, event delegation calls, and `essor`/`essor/server` imports
 */
import * as t from '@babel/types';
import { createContext, emitArtifacts } from './context';
import { transformSignals } from './transforms/signals';
import { transformProps } from './transforms/props';
import { transformMapToFor } from './transforms/map-to-for';
import { transformHMR } from './transforms/hmr';
import { parseJSX } from './parse';
import { generateClient } from './generate/client';
import { generateServer } from './generate/server';
import type { PluginOptions } from './types';
import type { NodePath, PluginObject } from '@babel/core';

function replaceWithGenerated(
  path: NodePath<t.JSXElement | t.JSXFragment>,
  code: t.Expression,
): void {
  // Unwrap zero-arg IIFE directly into enclosing arrow body or return statement.
  if (
    t.isCallExpression(code) &&
    code.arguments.length === 0 &&
    t.isArrowFunctionExpression(code.callee) &&
    code.callee.params.length === 0 &&
    t.isBlockStatement(code.callee.body)
  ) {
    if (path.parentPath.isArrowFunctionExpression() && path.parentKey === 'body') {
      path.replaceWith(code.callee.body);
      return;
    }
    if (
      path.parentPath.isReturnStatement() &&
      path.parentKey === 'argument' &&
      path.parentPath.parentPath?.isBlockStatement()
    ) {
      path.parentPath.replaceWithMultiple(code.callee.body.body);
      return;
    }
  }
  path.replaceWith(code);
}

function hasJSXInProgram(program: t.Program): boolean {
  let found = false;
  t.traverseFast(program, (node) => {
    if (t.isJSXElement(node) || t.isJSXFragment(node)) {
      found = true;
      return t.traverseFast.stop;
    }
  });
  return found;
}

export default function essorBabelPlugin(): PluginObject {
  return {
    name: 'babel-plugin-essor',
    manipulateOptions({ filename }: any, parserOpts: any) {
      if (!parserOpts.plugins) parserOpts.plugins = [];
      if (!parserOpts.plugins.includes('jsx')) parserOpts.plugins.push('jsx');
      if (
        filename &&
        /\.[cm]?tsx?$/i.test(filename) &&
        !parserOpts.plugins.includes('typescript')
      ) {
        parserOpts.plugins.push('typescript');
      }
    },
    visitor: {
      Program: {
        enter(path: NodePath<t.Program>, state: any) {
          const filename = state.filename || 'unknown.tsx';
          const options: PluginOptions = state.opts || {};
          const ctx = createContext(path, filename, options);
          state.essorContext = ctx;

          const hasJSX = hasJSXInProgram(path.node);
          transformSignals(path, ctx);
          if (hasJSX) {
            transformProps(path, ctx);
            transformMapToFor(path);
          }
          transformHMR(path, ctx);
        },

        exit(_path: NodePath<t.Program>, state: any) {
          const ctx = state.essorContext;
          if (ctx) emitArtifacts(ctx);
        },
      },

      JSXElement(path: NodePath<t.JSXElement>, state: any) {
        const ctx = state.essorContext;
        if (!ctx) return;
        if (path.parent.type === 'JSXElement' || path.parent.type === 'JSXFragment') return;
        const ir = parseJSX(path.node, ctx, false, path);
        const code = ctx.mode === 'server' ? generateServer(ir, ctx) : generateClient(ir, ctx);
        replaceWithGenerated(path, code);
      },

      JSXFragment(path: NodePath<t.JSXFragment>, state: any) {
        const ctx = state.essorContext;
        if (!ctx) return;
        if (path.parent.type === 'JSXElement' || path.parent.type === 'JSXFragment') return;
        const ir = parseJSX(path.node, ctx, false, path);
        const code = ctx.mode === 'server' ? generateServer(ir, ctx) : generateClient(ir, ctx);
        replaceWithGenerated(path, code);
      },
    },
  };
}

essorBabelPlugin.version = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '0.0.0';
