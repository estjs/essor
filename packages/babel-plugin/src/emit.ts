/**
 * Emit artifacts - imports, templates, delegated events.
 */
import * as t from '@babel/types';
import type { CompileContext } from './types';

/** Runtime helpers that live in `essor/server` (server mode only). */
export const SERVER_EXPORTS: ReadonlySet<string> = new Set([
  'signal',
  'computed',
  'reactive',
  'shallowReactive',
  'shallowSignal',
  'omitProps',
  'ssr',
  'ssrSpread',
  'ssrAttr',
  'ssrBind',
  'ssrClass',
  'ssrStyle',
  'ssrSelected',
  'ssrTextValue',
  'ssrTextContent',
  'ssrTextContentValue',
  'getSSRSelectValue',
  'withSSRSelectValue',
  'Transition',
  'TransitionGroup',
  'resolve',
  'unsafeHTML',
  'ssrComponent',
  'For',
  'Show',
  'Fragment',
  'Portal',
  'Suspense',
  'getHydrationKey',
  'resetHydrationKey',
  'escape',
]);

export function emitArtifacts(ctx: CompileContext): void {
  emitTemplates(ctx);
  if (ctx.mode === 'client' || ctx.mode === 'hydrate') {
    emitDelegateEvents(ctx);
  }
  emitImports(ctx);
}

function findFirstNonImportIndex(body: t.Statement[]): number {
  for (const [i, element] of body.entries()) {
    if (!t.isImportDeclaration(element)) return i;
  }
  return 0;
}

function emitImports(ctx: CompileContext): void {
  const imports = ctx.imports.getAll();
  if (imports.size === 0) return;

  const clientSpecifiers: t.ImportSpecifier[] = [];
  const serverSpecifiers: t.ImportSpecifier[] = [];

  for (const [name, id] of imports.entries()) {
    const spec = t.importSpecifier(id, t.identifier(name));
    if (ctx.mode === 'server' && SERVER_EXPORTS.has(name)) {
      serverSpecifiers.push(spec);
    } else {
      clientSpecifiers.push(spec);
    }
  }

  const importDecls: t.ImportDeclaration[] = [];
  if (clientSpecifiers.length > 0) {
    importDecls.push(t.importDeclaration(clientSpecifiers, t.stringLiteral('essor')));
  }
  if (serverSpecifiers.length > 0) {
    importDecls.push(t.importDeclaration(serverSpecifiers, t.stringLiteral('essor/server')));
  }

  for (let i = importDecls.length - 1; i >= 0; i--) {
    ctx.programPath.node.body.unshift(importDecls[i]);
  }
}

function emitTemplates(ctx: CompileContext): void {
  const templates = ctx.templates.getAll();
  const declarations: t.VariableDeclaration[] = [];

  if (templates.length > 0) {
    const templateFn = ctx.imports.get('template');

    for (const { id, html, svg } of templates) {
      const args: t.Expression[] = [t.stringLiteral(html)];
      if (svg) args.push(t.booleanLiteral(true));
      const callExpr = t.callExpression(templateFn, args);
      t.addComment(callExpr, 'leading', '#__PURE__', false);
      declarations.push(t.variableDeclaration('const', [t.variableDeclarator(id, callExpr)]));
    }
  }

  if (ctx.mode === 'server') {
    for (const { id, parts } of ctx.templates.getAllArrays()) {
      const arrayLiteral = t.arrayExpression(parts.map((part) => t.stringLiteral(part)));
      declarations.push(
        t.variableDeclaration('const', [t.variableDeclarator(t.identifier(id), arrayLiteral)]),
      );
    }
  }

  if (declarations.length === 0) return;
  const body = ctx.programPath.node.body;
  body.splice(findFirstNonImportIndex(body), 0, ...declarations);
}

function emitDelegateEvents(ctx: CompileContext): void {
  if (!ctx.delegatedEvents || ctx.delegatedEvents.size === 0) return;
  const delegateFn = ctx.imports.get('delegateEvents');
  const eventTypes = Array.from(ctx.delegatedEvents).sort();
  ctx.programPath.node.body.push(
    t.expressionStatement(
      t.callExpression(delegateFn, [
        t.arrayExpression(eventTypes.map((type) => t.stringLiteral(type))),
      ]),
    ),
  );
}
