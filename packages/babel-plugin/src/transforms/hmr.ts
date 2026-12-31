/**
 * Pass 4: Development HMR instrumentation.
 *
 * Computes a structural AST signature hash per component (without serializing
 * back to JS via `@babel/generator`), wraps component factories with `createHMRComponent`,
 * and registers updates with the active bundler's HMR runtime.
 */
import * as t from '@babel/types';
import { isArray } from '@estjs/shared';
import { type FnPath, checkHasJSXReturn } from '../ast';
import { RUNTIME_IDENTIFIER } from '../constants';
import type { NodePath } from '@babel/core';
import type { Binding } from '@babel/traverse';
import type { CompileContext } from '../context';

const HMR_COMPONENT_NAME = RUNTIME_IDENTIFIER.HMR_COMPONENT;
const HMR_REGISTRY_NAME = '__$registry$__';
const ESSOR_IMPORT = 'essor';
const HMR_IMPORTS = new Set(['createApp', 'hydrate', 'createComponent']);
const PATH_SEPARATOR_REGEX = /[/\\]/;

type AnyFunction = t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression;

type HmrBindings = {
  createComponent: Map<string, Binding>;
  mount: Map<string, Binding>;
};

function isHmrEnabled(ctx: CompileContext): boolean {
  const options = ctx.options as CompileContext['options'] & { bundler?: string };
  return options.hmr === true && !!options.bundler && ctx.mode !== 'server';
}

function getFileBasename(ctx: CompileContext): string {
  const options = ctx.options as CompileContext['options'] & { filename?: string };
  const filename = ctx.filename || options.filename || 'unknown.tsx';
  const segments = filename.split(PATH_SEPARATOR_REGEX);
  return segments[segments.length - 1] || filename;
}

function simpleHash(value: string): string {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

/** Deterministic structural AST hash (replaces @babel/generator for HMR signatures). */
function hashAstNode(node: t.Node | null | undefined, parts: string[]): void {
  if (!node) {
    parts.push('N');
    return;
  }
  parts.push(node.type);
  if (t.isIdentifier(node) || t.isJSXIdentifier(node)) {
    parts.push(':', node.name);
    return;
  }
  if (t.isJSXText(node)) {
    parts.push(':', node.value);
    return;
  }
  if (
    t.isStringLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node) ||
    t.isBigIntLiteral(node)
  ) {
    parts.push(':', String(node.value));
    return;
  }
  if (t.isRegExpLiteral(node)) {
    parts.push(':', node.pattern, '/', node.flags);
    return;
  }
  if (t.isTemplateElement(node)) {
    parts.push(':', node.value.raw);
    return;
  }
  if ('operator' in node && typeof node.operator === 'string') {
    parts.push(':', node.operator);
  }
  const keys = t.VISITOR_KEYS[node.type];
  if (!keys) return;
  for (const key of keys) {
    const val = (node as unknown as Record<string, unknown>)[key];
    if (isArray(val)) {
      parts.push('[');
      for (let j = 0; j < val.length; j++) hashAstNode(val[j] as t.Node, parts);
      parts.push(']');
    } else if (val && typeof val === 'object' && 'type' in val) {
      hashAstNode(val as t.Node, parts);
    }
  }
}

function computeSignature(fn: AnyFunction, fileName: string): string {
  const parts: string[] = [];
  hashAstNode(fn.body, parts);
  parts.push(fileName);
  return simpleHash(parts.join(''));
}

function isFunctionLikeExpressionPath(
  path: NodePath<t.Node | null>,
): path is NodePath<t.FunctionExpression | t.ArrowFunctionExpression> {
  return path.isFunctionExpression() || path.isArrowFunctionExpression();
}

function unwrapTopLevelDeclaration(
  statementPath: NodePath<t.Statement | t.ModuleDeclaration>,
): NodePath<t.FunctionDeclaration | t.VariableDeclaration> | null {
  if (statementPath.isFunctionDeclaration() || statementPath.isVariableDeclaration()) {
    return statementPath as NodePath<t.FunctionDeclaration | t.VariableDeclaration>;
  }
  if (statementPath.isExportNamedDeclaration() || statementPath.isExportDefaultDeclaration()) {
    const declarationPath = statementPath.get('declaration');
    if (
      declarationPath &&
      !isArray(declarationPath) &&
      (declarationPath.isFunctionDeclaration() || declarationPath.isVariableDeclaration())
    ) {
      return declarationPath as NodePath<t.FunctionDeclaration | t.VariableDeclaration>;
    }
  }
  return null;
}

function isTypeOnlyExport(statementPath: NodePath<t.Statement | t.ModuleDeclaration>): boolean {
  if (!statementPath.isExportNamedDeclaration()) return false;
  const { declaration, exportKind, specifiers } = statementPath.node;
  if (exportKind === 'type') return true;
  if (t.isTSTypeAliasDeclaration(declaration) || t.isTSInterfaceDeclaration(declaration)) {
    return true;
  }
  return (
    specifiers.length > 0 &&
    specifiers.every((specifier) => 'exportKind' in specifier && specifier.exportKind === 'type')
  );
}

function hasOnlyComponentSpecifiers(
  statementPath: NodePath<t.ExportNamedDeclaration>,
  components: Set<string>,
): boolean {
  const { node } = statementPath;
  if (node.declaration || node.source || node.specifiers.length === 0) return false;
  return node.specifiers.every(
    (specifier) =>
      t.isExportSpecifier(specifier) &&
      t.isIdentifier(specifier.local) &&
      components.has(specifier.local.name),
  );
}

function getEssorHmrBindings(programPath: NodePath<t.Program>): HmrBindings {
  const bindings: HmrBindings = { createComponent: new Map(), mount: new Map() };
  for (const statementPath of programPath.get('body')) {
    if (!statementPath.isImportDeclaration() || statementPath.node.source.value !== ESSOR_IMPORT) {
      continue;
    }
    for (const specifier of statementPath.node.specifiers) {
      if (!t.isImportSpecifier(specifier)) continue;
      const imported = specifier.imported;
      const importedName = t.isIdentifier(imported) ? imported.name : imported.value;
      if (!HMR_IMPORTS.has(importedName)) continue;
      const binding = statementPath.scope.getBinding(specifier.local.name);
      if (!binding) continue;
      const bucket = importedName === 'createComponent' ? bindings.createComponent : bindings.mount;
      bucket.set(specifier.local.name, binding);
    }
  }
  return bindings;
}

function hasImportBinding(path: NodePath, name: string, bindings: Map<string, Binding>): boolean {
  return bindings.has(name) && path.scope.getBinding(name) === bindings.get(name);
}

function generatedImportName(ctx: CompileContext, name: string): string | undefined {
  return ctx.imports.has(name) ? ctx.imports.get(name).name : undefined;
}

function isMountCallee(
  callPath: NodePath<t.CallExpression>,
  ctx: CompileContext,
  bindings: HmrBindings,
): boolean {
  const callee = callPath.node.callee;
  if (!t.isIdentifier(callee)) return false;
  if (hasImportBinding(callPath, callee.name, bindings.mount)) return true;
  return (
    callee.name === generatedImportName(ctx, 'createApp') ||
    callee.name === generatedImportName(ctx, 'hydrate')
  );
}

function isCreateComponentCallee(
  callPath: NodePath<t.CallExpression>,
  ctx: CompileContext,
  bindings: HmrBindings,
): boolean {
  const callee = callPath.node.callee;
  if (!t.isIdentifier(callee)) return false;
  return (
    hasImportBinding(callPath, callee.name, bindings.createComponent) ||
    callee.name === generatedImportName(ctx, 'createComponent')
  );
}

function isHmrComponentCall(value: t.Node | null | undefined): value is t.CallExpression {
  return (
    t.isCallExpression(value) &&
    t.isIdentifier(value.callee) &&
    value.callee.name === HMR_COMPONENT_NAME
  );
}

function canWrapArgument(value: t.CallExpression['arguments'][number] | undefined): boolean {
  return !!value && !t.isSpreadElement(value) && !t.isArgumentPlaceholder(value);
}

function createMetadataStatements(name: string, signature: string, hmrId: string): t.Statement[] {
  return [
    t.expressionStatement(
      t.assignmentExpression(
        '=',
        t.memberExpression(t.identifier(name), t.identifier('__signature')),
        t.stringLiteral(signature),
      ),
    ),
    t.expressionStatement(
      t.assignmentExpression(
        '=',
        t.memberExpression(t.identifier(name), t.identifier('__hmrId')),
        t.stringLiteral(hmrId),
      ),
    ),
  ];
}

function createDisposeStatement(appId: t.Identifier): t.ExpressionStatement {
  const hot = t.memberExpression(
    t.metaProperty(t.identifier('import'), t.identifier('meta')),
    t.identifier('hot'),
  );
  const dispose = t.optionalMemberExpression(hot, t.identifier('dispose'), false, true);
  const unmount = t.optionalCallExpression(
    t.optionalMemberExpression(appId, t.identifier('unmount'), false, true),
    [],
    true,
  );
  return t.expressionStatement(
    t.optionalCallExpression(dispose, [t.arrowFunctionExpression([], unmount)], false),
  );
}

interface HmrState {
  components: Set<string>;
  signatures: Map<string, string>;
}

const stateByContext = new WeakMap<object, HmrState>();

function getHmrState(
  ctx: CompileContext,
  components?: Set<string>,
  signatures?: Map<string, string>,
): HmrState {
  let state = stateByContext.get(ctx);
  if (!state) {
    state = {
      components: components ?? new Set<string>(),
      signatures: signatures ?? new Map<string, string>(),
    };
    stateByContext.set(ctx, state);
  } else {
    if (components && state.components !== components) state.components = components;
    if (signatures && state.signatures !== signatures) state.signatures = signatures;
  }
  return state;
}

export function collectTopLevelHmrComponents(
  programPath: NodePath<t.Program>,
  ctx: CompileContext,
  hmrComponents?: Set<string>,
  hmrSignatures?: Map<string, string>,
): void {
  if (!isHmrEnabled(ctx)) return;
  const state = getHmrState(ctx, hmrComponents, hmrSignatures);
  const fileName = getFileBasename(ctx);
  const deferredExports: NodePath<t.Statement | t.ModuleDeclaration>[] = [];

  for (const statementPath of programPath.get('body')) {
    if (statementPath.isExportDefaultDeclaration()) {
      const declPath = statementPath.get('declaration');
      if (
        declPath.isFunctionDeclaration() &&
        !declPath.node.id &&
        checkHasJSXReturn(declPath as FnPath)
      ) {
        declPath.node.id = programPath.scope.generateUidIdentifier('default');
      } else if (isFunctionLikeExpressionPath(declPath) && checkHasJSXReturn(declPath as FnPath)) {
        const id = programPath.scope.generateUidIdentifier('default');
        statementPath.replaceWithMultiple([
          t.variableDeclaration('const', [
            t.variableDeclarator(t.cloneNode(id), t.cloneNode(declPath.node, true)),
          ]),
          t.exportDefaultDeclaration(t.identifier(id.name)),
        ]);
        state.components.add(id.name);
        state.signatures.set(id.name, computeSignature(declPath.node, fileName));
        continue;
      }
    }

    const declarationPath = unwrapTopLevelDeclaration(statementPath);
    let allDeclsAreComponents = false;
    if (declarationPath?.isFunctionDeclaration()) {
      const id = declarationPath.node.id;
      if (id && checkHasJSXReturn(declarationPath as FnPath)) {
        state.components.add(id.name);
        state.signatures.set(id.name, computeSignature(declarationPath.node, fileName));
        allDeclsAreComponents = true;
      }
    } else if (declarationPath?.isVariableDeclaration()) {
      const decls = declarationPath.get('declarations');
      allDeclsAreComponents = decls.length > 0;
      for (const variablePath of decls) {
        const idPath = variablePath.get('id');
        const initPath = variablePath.get('init');
        if (
          idPath.isIdentifier() &&
          isFunctionLikeExpressionPath(initPath) &&
          checkHasJSXReturn(initPath as FnPath)
        ) {
          state.components.add(idPath.node.name);
          state.signatures.set(idPath.node.name, computeSignature(initPath.node, fileName));
        } else {
          allDeclsAreComponents = false;
        }
      }
    }

    if (
      (statementPath.isExportNamedDeclaration() || statementPath.isExportDefaultDeclaration()) &&
      !isTypeOnlyExport(statementPath) &&
      !allDeclsAreComponents
    ) {
      deferredExports.push(statementPath);
    }
  }

  for (const exportPath of deferredExports) {
    if (
      exportPath.isExportDefaultDeclaration() &&
      t.isIdentifier(exportPath.node.declaration) &&
      state.components.has(exportPath.node.declaration.name)
    ) {
      continue;
    }
    if (
      exportPath.isExportNamedDeclaration() &&
      hasOnlyComponentSpecifiers(exportPath, state.components)
    ) {
      continue;
    }
    state.components.clear();
    state.signatures.clear();
    break;
  }
}

export function applyHmr(
  programPath: NodePath<t.Program>,
  ctx: CompileContext,
  hmrComponents?: Set<string>,
  hmrSignatures?: Map<string, string>,
): void {
  if (!isHmrEnabled(ctx)) return;
  const state = getHmrState(ctx, hmrComponents, hmrSignatures);
  const fileName = getFileBasename(ctx);
  const fileHash = simpleHash(fileName);
  const bindings = getEssorHmrBindings(programPath);

  programPath.traverse({
    CallExpression(callPath) {
      if (isCreateComponentCallee(callPath, ctx, bindings)) {
        const firstArg = callPath.node.arguments[0];
        if (canWrapArgument(firstArg)) callPath.node.callee = t.identifier(HMR_COMPONENT_NAME);
        return;
      }
      if (!isMountCallee(callPath, ctx, bindings)) return;
      const firstArg = callPath.node.arguments[0];
      if (!canWrapArgument(firstArg) || isHmrComponentCall(firstArg)) return;
      callPath.node.arguments[0] = t.callExpression(t.identifier(HMR_COMPONENT_NAME), [firstArg]);
    },
  });

  if (state.components.size === 0) return;

  const nextBody: t.Statement[] = [];
  for (const statementPath of programPath.get('body')) {
    const expressionPath = statementPath.isExpressionStatement()
      ? statementPath.get('expression')
      : null;
    if (expressionPath?.isCallExpression() && isMountCallee(expressionPath, ctx, bindings)) {
      const appId = programPath.scope.generateUidIdentifier('app');
      nextBody.push(
        t.variableDeclaration('const', [t.variableDeclarator(appId, expressionPath.node)]),
      );
      nextBody.push(createDisposeStatement(appId));
      continue;
    }

    nextBody.push(statementPath.node);
    const declarationPath = unwrapTopLevelDeclaration(statementPath);
    if (!declarationPath) continue;
    if (declarationPath.isFunctionDeclaration()) {
      const id = declarationPath.node.id;
      if (id && state.components.has(id.name)) {
        const sig =
          state.signatures.get(id.name) ?? computeSignature(declarationPath.node, fileName);
        nextBody.push(...createMetadataStatements(id.name, sig, `${fileHash}:${id.name}`));
      }
    } else {
      for (const variablePath of declarationPath.get('declarations')) {
        const idPath = variablePath.get('id');
        const initPath = variablePath.get('init');
        if (
          idPath.isIdentifier() &&
          state.components.has(idPath.node.name) &&
          isFunctionLikeExpressionPath(initPath)
        ) {
          const name = idPath.node.name;
          const sig = state.signatures.get(name) ?? computeSignature(initPath.node, fileName);
          nextBody.push(...createMetadataStatements(name, sig, `${fileHash}:${name}`));
        }
      }
    }
  }

  nextBody.push(
    t.variableDeclaration('const', [
      t.variableDeclarator(
        t.identifier(HMR_REGISTRY_NAME),
        t.arrayExpression([...state.components].map((name) => t.identifier(name))),
      ),
    ]),
  );
  programPath.node.body = nextBody;
}

export function transformHMR(programPath: NodePath<t.Program>, ctx: CompileContext): void {
  if (!isHmrEnabled(ctx)) return;
  const state = getHmrState(ctx);
  collectTopLevelHmrComponents(programPath, ctx, state.components, state.signatures);
  applyHmr(programPath, ctx, state.components, state.signatures);
}
