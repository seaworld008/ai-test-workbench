// @ts-check
import {
  DOM_TAINT_READERS,
  MUTATING_METHODS,
  PURE_GLOBAL_FNS,
  PURE_READ_OR_LOCATOR_METHODS,
  bodyHasRealExpect,
  collectAssignTargetNames,
  collectBindingIdentifiers,
  collectStrictDestructuredIds,
  extractDomTaintMeta,
  extractRootIdentifierName,
  isAssignmentOperatorKind,
  isResponseStatusReadExpr,
  normalizeLocatorExprKey,
} from './symbol-helpers.mjs';
import { unwrapExpr } from './ts-loader.mjs';

export { DOM_TAINT_READERS, normalizeLocatorExprKey };

/**
 * Extracts single-pass lexical + mutation-aware symbol facts over a TS/JS spec `SourceFile` (`WU-05`, v6.2.1):
 * - Single-assignment `const`/`let`/`var` & unoverridden default-param initializers (excluding mutable Array/Object literals)
 * - Structured DOM-read taint variables with `{ locatorKey, reader, readPos }` across destructuring & `.all()`
 * - Intervening action positions per test scope to distinguish self-ref cheats from before/after mutation checks
 * - Locator aliases, HTTP status variables, count variables, `expect`/`soft`/`configure`/`extend` aliases
 *
 * @param {any} ts
 * @param {any} sf
 */
export function buildSymbolTable(ts, sf) {
  /** @type {Map<string, any>} */
  const constMap = new Map();
  /** @type {Set<string>} */
  const shadowedConsts = new Set();
  /** @type {Map<string, any>} */
  const strictConstMap = new Map();
  /** @type {Set<string>} */
  const shadowedStrictConsts = new Set();
  /** @type {Set<string>} */
  const mutatedVars = new Set();
  /** @type {Map<string, number>} */
  const fnMaxPassedArgs = new Map();
  /** @type {Map<string, { locatorKey: string, reader: string, readPos: number }>} */
  const domTaintedVars = new Map();
  /** @type {Map<string, string>} */
  const locatorAliases = new Map();
  /** @type {Set<string>} */
  const statusVars = new Set();
  /** @type {Map<string, string>} */
  const countVars = new Map();
  /** @type {Map<string, number[]>} */
  const actionPositions = new Map();
  /** @type {Map<string, { kind: 'expect' | 'soft' | 'extend', isSoft: boolean }>} */
  const expectAliases = new Map();
  /** @type {Map<string, any>} */
  const namedRouteHandlers = new Map();
  /** @type {Set<string>} */
  const localAssertHelpers = new Set();
  /** @type {Set<string>} */
  const trustedHelperImports = new Set();

  /** @param {any} n @returns {string} */
  const getTextSafe = (n) => {
    try {
      return n ? n.getText(sf).trim() : '';
    } catch {
      return '';
    }
  };

  /** @param {any} node @param {string} currentScope */
  const resolveTestScope = (node, currentScope) => {
    if (!ts.isCallExpression(node)) return currentScope;
    const calleeText = getTextSafe(node.expression).replace(/\s+/g, '');
    if (/^(?:test|it)(?:\.(?:only|skip|fixme|fail|slow))?$/.test(calleeText) && node.arguments.length >= 2) {
      const arg0 = unwrapExpr(ts, node.arguments[0]);
      const title =
        ts.isStringLiteral(arg0) || ts.isNoSubstitutionTemplateLiteral(arg0)
          ? arg0.text
          : getTextSafe(arg0).slice(0, 80);
      if (title) return title;
    }
    return currentScope;
  };

  /** @param {any} fnNode @returns {boolean} */
  const isTestCallbackFn = (fnNode) => {
    if (!fnNode?.parent || !ts.isCallExpression(fnNode.parent)) return false;
    const calleeText = getTextSafe(fnNode.parent.expression).replace(/\s+/g, '');
    return (
      /^(?:test|it)(?:\.(?:only|skip|fixme|fail|slow))?$/.test(calleeText) &&
      Array.from(fnNode.parent.arguments || []).includes(fnNode)
    );
  };

  // Pass 1: collect all mutations & call-site argument counts before populating `constMap`
  /** @param {any} node @param {string} scopeKey */
  const collectMutations = (node, scopeKey) => {
    const nextScope = resolveTestScope(node, scopeKey);

    if (
      (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      !isTestCallbackFn(node)
    ) {
      for (const param of node.parameters || []) {
        /** @type {string[]} */
        const pNames = [];
        collectBindingIdentifiers(ts, param.name, pNames);
        for (const pName of pNames) shadowedStrictConsts.add(`${nextScope}::${pName}`);
      }
    }

    if (ts.isBinaryExpression(node) && isAssignmentOperatorKind(ts, node.operatorToken.kind)) {
      /** @type {string[]} */
      const targets = [];
      collectAssignTargetNames(ts, node.left, targets);
      for (const name of targets) {
        mutatedVars.add(`${scopeKey}::${name}`);
        mutatedVars.add(`<file>::${name}`);
      }
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      const root = extractRootIdentifierName(ts, node.operand);
      if (root) {
        mutatedVars.add(`${scopeKey}::${root}`);
        mutatedVars.add(`<file>::${root}`);
      }
    } else if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) {
        const fnName = node.expression.text;
        const prev = fnMaxPassedArgs.get(fnName) || 0;
        if (node.arguments.length > prev) fnMaxPassedArgs.set(fnName, node.arguments.length);
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        if (MUTATING_METHODS.has(method)) {
          const root = extractRootIdentifierName(ts, node.expression.expression);
          if (root) {
            mutatedVars.add(`${scopeKey}::${root}`);
            mutatedVars.add(`<file>::${root}`);
          }
        } else if (
          ts.isIdentifier(node.expression.expression) &&
          ((node.expression.expression.text === 'Object' && method === 'assign') ||
            (node.expression.expression.text === 'Reflect' && (method === 'set' || method === 'deleteProperty'))) &&
          node.arguments[0]
        ) {
          const root = extractRootIdentifierName(ts, node.arguments[0]);
          if (root) {
            mutatedVars.add(`${scopeKey}::${root}`);
            mutatedVars.add(`<file>::${root}`);
          }
        }
      }
    }

    ts.forEachChild(node, (/** @type {any} */ child) => collectMutations(child, nextScope));
  };
  collectMutations(sf, '<file>');

  /** @param {string} scopeKey @param {string} idName @param {any} init */
  const registerConstInit = (scopeKey, idName, init) => {
    const scopedId = `${scopeKey}::${idName}`;
    if (ts.isArrayLiteralExpression(init) || ts.isObjectLiteralExpression(init)) return;
    if (mutatedVars.has(scopedId) || mutatedVars.has(`<file>::${idName}`)) return;
    if (constMap.has(scopedId)) {
      shadowedConsts.add(scopedId);
      constMap.delete(scopedId);
    } else if (!shadowedConsts.has(scopedId)) {
      constMap.set(scopedId, init);
    }
  };

  /** @param {string} scopeKey @param {string} idName @param {any} init */
  const registerStrictConstInit = (scopeKey, idName, init) => {
    const scopedId = `${scopeKey}::${idName}`;
    if (mutatedVars.has(scopedId) || mutatedVars.has(`<file>::${idName}`)) return;
    if (strictConstMap.has(scopedId)) {
      shadowedStrictConsts.add(scopedId);
      strictConstMap.delete(scopedId);
    } else if (!shadowedStrictConsts.has(scopedId)) {
      strictConstMap.set(scopedId, init);
    }
  };

  /** @param {string} scopeKey @param {any} rawNode @param {Set<string>} [seen] */
  const resolvesToBooleanTrue = (scopeKey, rawNode, seen = new Set()) => {
    const u = unwrapExpr(ts, rawNode);
    if (!u) return false;
    if (u.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (ts.isIdentifier(u) && !seen.has(u.text)) {
      const bound = constMap.get(`${scopeKey}::${u.text}`) || constMap.get(`<file>::${u.text}`);
      if (bound) return resolvesToBooleanTrue(scopeKey, bound, new Set([...seen, u.text]));
    }
    return false;
  };

  /** @param {string} scopeKey @param {any} objArg */
  const hasConfigureSoftTrue = (scopeKey, objArg) => {
    const u = unwrapExpr(ts, objArg);
    if (!u || !ts.isObjectLiteralExpression(u)) return false;
    for (const p of u.properties) {
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === 'soft' && resolvesToBooleanTrue(scopeKey, p.name)) {
        return true;
      }
      if (
        ts.isPropertyAssignment(p) &&
        ((ts.isIdentifier(p.name) && p.name.text === 'soft') ||
          (ts.isStringLiteral(p.name) && p.name.text === 'soft')) &&
        resolvesToBooleanTrue(scopeKey, p.initializer)
      ) {
        return true;
      }
    }
    return false;
  };

  /** @param {string} scopeKey @param {number} pos */
  const recordActionPos = (scopeKey, pos) => {
    const list = actionPositions.get(scopeKey) || [];
    list.push(pos);
    actionPositions.set(scopeKey, list);
  };

  /** @param {any} fnNode @param {string} scopeKey @param {string | null} fnName */
  const registerDefaultParams = (fnNode, scopeKey, fnName) => {
    const params = fnNode?.parameters || [];
    const maxPassed = fnName ? fnMaxPassedArgs.get(fnName) || 0 : 0;
    for (let i = 0; i < params.length; i += 1) {
      const param = params[i];
      if (!param.initializer || !ts.isIdentifier(param.name)) continue;
      if (fnName && maxPassed > i) continue;
      registerConstInit(scopeKey, param.name.text, unwrapExpr(ts, param.initializer));
    }
  };

  /** @param {any} node @param {string} scopeKey */
  const visit = (node, scopeKey) => {
    const nextScope = resolveTestScope(node, scopeKey);

    if (ts.isImportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const modText = node.moduleSpecifier.text;
      if (/^(?:\.\.?\/|@?fixtures\/|.*fixtures\/base)/.test(modText) && node.importClause?.namedBindings) {
        if (ts.isNamedImports(node.importClause.namedBindings)) {
          for (const spec of node.importClause.namedBindings.elements) trustedHelperImports.add(spec.name.text);
        }
      }
    }

    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      namedRouteHandlers.set(node.name.text, node);
      if (bodyHasRealExpect(ts, node.body)) localAssertHelpers.add(node.name.text);
      registerDefaultParams(node, nextScope, node.name.text);
    } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const parentName =
        node.parent && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)
          ? node.parent.name.text
          : null;
      registerDefaultParams(node, nextScope, parentName);
    }

    if (ts.isCallExpression(node) && scopeKey !== '<file>') {
      const callPos = typeof node.getStart === 'function' ? node.getStart(sf) : node.pos || 0;
      const isExpectCallOrChain = (() => {
        let cur = node.expression;
        while (cur) {
          if (ts.isIdentifier(cur)) return cur.text === 'expect' || expectAliases.has(cur.text);
          if (ts.isPropertyAccessExpression(cur)) cur = cur.expression;
          else if (ts.isCallExpression(cur)) cur = cur.expression;
          else break;
        }
        return false;
      })();
      if (!isExpectCallOrChain) {
        if (ts.isPropertyAccessExpression(node.expression)) {
          const m = node.expression.name.text;
          if (!PURE_READ_OR_LOCATOR_METHODS.has(m)) {
            recordActionPos(scopeKey, callPos);
          }
        } else if (ts.isIdentifier(node.expression) && !PURE_GLOBAL_FNS.has(node.expression.text)) {
          recordActionPos(scopeKey, callPos);
        }
      }
    }

    if (ts.isVariableDeclaration(node)) {
      const isStrictConst = Boolean(
        node.parent && ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const)
      );
      if (!isStrictConst) {
        /** @type {string[]} */
        const nonConstIds = [];
        collectBindingIdentifiers(ts, node.name, nonConstIds);
        for (const idName of nonConstIds) {
          const scopedId = `${scopeKey}::${idName}`;
          shadowedStrictConsts.add(scopedId);
          strictConstMap.delete(scopedId);
        }
      }
    }

    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unwrapExpr(ts, node.initializer);
      const isStrictConst = Boolean(
        node.parent && ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const)
      );
      if (isStrictConst) {
        if (ts.isIdentifier(node.name)) {
          registerStrictConstInit(scopeKey, node.name.text, init);
        } else if (ts.isArrayBindingPattern(node.name) || ts.isObjectBindingPattern(node.name)) {
          /** @type {string[]} */
          const strictIds = [];
          collectStrictDestructuredIds(ts, node.name, strictIds);
          for (const idName of strictIds) registerStrictConstInit(scopeKey, idName, init);
        }
      }
      const taintMeta = extractDomTaintMeta(ts, sf, init, domTaintedVars, locatorAliases, scopeKey);

      if (ts.isIdentifier(node.name)) {
        const idName = node.name.text;
        const scopedId = `${scopeKey}::${idName}`;
        registerConstInit(scopeKey, idName, init);

        if (taintMeta) {
          domTaintedVars.set(scopedId, taintMeta);
          if (taintMeta.reader === 'count' && taintMeta.locatorKey) countVars.set(scopedId, taintMeta.locatorKey);
        }
        if (isResponseStatusReadExpr(ts, sf, init)) statusVars.add(scopedId);
        if (
          ts.isCallExpression(init) &&
          ts.isPropertyAccessExpression(init.expression) &&
          /^(?:locator|getBy[A-Z][A-Za-z]+|frameLocator|first|last|nth|filter)$/.test(init.expression.name.text)
        ) {
          locatorAliases.set(scopedId, normalizeLocatorExprKey(ts, sf, init, locatorAliases, scopeKey));
        }
        if (ts.isPropertyAccessExpression(init) && (init.name.text === 'length' || init.name.text === 'size')) {
          const collKey = normalizeLocatorExprKey(ts, sf, init.expression, locatorAliases, scopeKey);
          if (collKey) countVars.set(scopedId, collKey);
        }
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
          namedRouteHandlers.set(idName, init);
          if (bodyHasRealExpect(ts, init.body)) localAssertHelpers.add(idName);
        }

        const initText = getTextSafe(init).replace(/\s+/g, '');
        if (initText === 'expect') expectAliases.set(idName, { kind: 'expect', isSoft: false });
        else if (initText === 'expect.soft') expectAliases.set(idName, { kind: 'soft', isSoft: true });
        else if (ts.isCallExpression(init)) {
          const cal = getTextSafe(init.expression).replace(/\s+/g, '');
          if (cal === 'expect.configure' || (ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'configure' && expectAliases.has(getTextSafe(init.expression.expression)))) {
            const softOn = hasConfigureSoftTrue(scopeKey, init.arguments[0]);
            expectAliases.set(idName, { kind: softOn ? 'soft' : 'expect', isSoft: softOn });
          } else if (cal === 'expect.extend' || (ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === 'extend' && /expect/i.test(getTextSafe(init.expression.expression)))) {
            expectAliases.set(idName, { kind: 'extend', isSoft: false });
          }
        }
      } else if (ts.isArrayBindingPattern(node.name) || ts.isObjectBindingPattern(node.name)) {
        /** @type {string[]} */
        const boundIds = [];
        collectBindingIdentifiers(ts, node.name, boundIds);
        for (const idName of boundIds) {
          const scopedId = `${scopeKey}::${idName}`;
          if (taintMeta) {
            domTaintedVars.set(scopedId, taintMeta);
            if (taintMeta.reader === 'all' && ts.isArrayBindingPattern(node.name)) {
              locatorAliases.set(scopedId, `${taintMeta.locatorKey}[item]`);
            }
          }
        }
      }
    }

    ts.forEachChild(node, (/** @type {any} */ child) => visit(child, nextScope));
  };

  visit(sf, '<file>');

  return {
    expectAliases,
    namedRouteHandlers,
    localAssertHelpers,
    trustedHelperImports,
    locatorAliases,
    /** @param {string | null | undefined} testTitle @param {string} idName */
    getConstInit(testTitle, idName) {
      const k = testTitle ? `${testTitle}::${idName}` : `<file>::${idName}`;
      return constMap.get(k) || constMap.get(`<file>::${idName}`) || null;
    },
    /** @param {string | null | undefined} testTitle @param {string} idName */
    getStrictConstInit(testTitle, idName) {
      if (testTitle) {
        const k = `${testTitle}::${idName}`;
        if (shadowedStrictConsts.has(k)) return null;
        if (strictConstMap.has(k)) return strictConstMap.get(k);
      }
      const fk = `<file>::${idName}`;
      if (shadowedStrictConsts.has(fk)) return null;
      return strictConstMap.get(fk) || null;
    },
    /** @param {string | null | undefined} testTitle @param {string} idName */
    isDomTainted(testTitle, idName) {
      const k = testTitle ? `${testTitle}::${idName}` : `<file>::${idName}`;
      return domTaintedVars.has(k) || domTaintedVars.has(`<file>::${idName}`);
    },
    /** @param {string | null | undefined} testTitle @param {string} idName */
    getDomTaintInfo(testTitle, idName) {
      const k = testTitle ? `${testTitle}::${idName}` : `<file>::${idName}`;
      return domTaintedVars.get(k) || domTaintedVars.get(`<file>::${idName}`) || null;
    },
    /** @param {string | null | undefined} testTitle @param {string} idName */
    isStatusVar(testTitle, idName) {
      const k = testTitle ? `${testTitle}::${idName}` : `<file>::${idName}`;
      return statusVars.has(k) || statusVars.has(`<file>::${idName}`);
    },
    /** @param {string | null | undefined} testTitle @param {string} idName */
    getCountVarTarget(testTitle, idName) {
      const k = testTitle ? `${testTitle}::${idName}` : `<file>::${idName}`;
      return countVars.get(k) || countVars.get(`<file>::${idName}`) || null;
    },
    /** @param {string | null | undefined} testTitle @param {string} idName */
    getLocatorAlias(testTitle, idName) {
      const k = testTitle ? `${testTitle}::${idName}` : `<file>::${idName}`;
      return locatorAliases.get(k) || locatorAliases.get(`<file>::${idName}`) || null;
    },
    /** @param {string | null | undefined} testTitle @param {number} fromPos @param {number} toPos */
    hasActionBetween(testTitle, fromPos, toPos) {
      if (!testTitle || fromPos >= toPos) return false;
      const list = actionPositions.get(testTitle);
      if (!list || list.length === 0) return false;
      return list.some((p) => p > fromPos && p < toPos);
    },
  };
}
