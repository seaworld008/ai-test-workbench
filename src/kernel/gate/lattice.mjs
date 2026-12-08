import {
  extractCallbackReturnExprs,
  inspectMatcherExpectedArgAst,
  isConstantExpressionAst,
} from './constant-eval.mjs';
import {
  classifyCustomDomainMatcherAst,
  extractNumericArray,
  extractScreenshotTolerances,
  extractStatusOracleMeta,
} from './lattice-helpers.mjs';
import { resolveTypeScriptCompiler, unwrapExpr } from './ts-loader.mjs';

export const S5_EXACT_MATCHERS = new Set([
  'toEqual', 'toStrictEqual', 'toHaveText', 'toHaveValue', 'toHaveValues',
  'toHaveURL', 'toMatchAriaSnapshot', 'toHaveScreenshot', 'toBe',
]);

export const S4_STRUCTURAL_MATCHERS = new Set([
  'toHaveCount', 'toHaveAttribute', 'toHaveJSProperty', 'toHaveCSS', 'toHaveClass',
  'toHaveRole', 'toHaveAccessibleName', 'toHaveAccessibleDescription', 'toHaveId', 'toHaveTitle',
]);

export const S3_PARTIAL_MATCHERS = new Set([
  'toContainText', 'toContain', 'toContainEqual', 'toMatch', 'toMatchObject', 'toHaveProperty',
]);

export const S3_WEB_FIRST_STATE_MATCHERS = new Set([
  'toBeFocused', 'toBeChecked', 'toBeDisabled', 'toBeEnabled', 'toBeEditable', 'toBeEmpty', 'toBeHidden', 'toBeOK',
]);

export const S2_STATE_MATCHERS = new Set(['toBeVisible', 'toBeAttached', 'toBeInViewport']);

export const S1_WEAK_MATCHERS = new Set([
  'toBeTruthy', 'toBeFalsy', 'toBeDefined', 'toBeNull', 'toBeUndefined', 'toBeNaN',
  'toBeGreaterThan', 'toBeGreaterThanOrEqual', 'toBeLessThan', 'toBeLessThanOrEqual', 'toBeCloseTo',
]);

export const DOMAIN_HELPERS = new Set(['expectAccessible', 'expectPerformanceBudget', 'expectApiContract']);

/** @param {any} ts @param {any} rawNode @returns {boolean} */
function isBooleanComparisonOrIncludesAst(ts, rawNode) {
  const n = unwrapExpr(ts, rawNode);
  if (!n) return false;
  if (ts.isBinaryExpression(n)) {
    const op = n.operatorToken.kind;
    return [
      ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken,
      ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken,
      ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken,
    ].includes(op);
  }
  if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
    return ['includes', 'some', 'every'].includes(n.expression.name.text);
  }
  return false;
}

/**
 * Unwraps an `expect(...)[.not].matcher(...)` AST `CallExpression`, including alias bindings (`WU-05`).
 * @param {any} ts @param {any} sf @param {any} callNode @param {any} [symbolTable]
 */
export function extractExpectChainFromCall(ts, sf, callNode, symbolTable = null) {
  if (!ts.isCallExpression(callNode)) return null;
  const callee = callNode.expression;

  if (ts.isIdentifier(callee) && DOMAIN_HELPERS.has(callee.text)) {
    return {
      kind: 'domainHelper',
      matcher: callee.text,
      actualNode: callNode.arguments[0] || null,
      expectedNode: callNode.arguments[1] || null,
      matcherArgs: [...callNode.arguments],
      isSoft: false,
      isPoll: false,
      isNegated: false,
    };
  }

  if (!ts.isPropertyAccessExpression(callee)) return null;
  const matcher = callee.name.text;

  let cur = callee.expression;
  let isNegated = false;
  while (cur && ts.isPropertyAccessExpression(cur)) {
    const propName = cur.name.text;
    if (propName === 'not') {
      isNegated = !isNegated;
      cur = cur.expression;
    } else if (propName === 'resolves' || propName === 'rejects') {
      cur = cur.expression;
    } else {
      break;
    }
  }

  if (!cur || !ts.isCallExpression(cur)) return null;
  const rootCallee = cur.expression;
  let isExpect = false;
  let isSoft = false;
  let isPoll = false;

  if (ts.isIdentifier(rootCallee)) {
    if (rootCallee.text === 'expect') {
      isExpect = true;
    } else if (symbolTable?.expectAliases?.has(rootCallee.text)) {
      isExpect = true;
      isSoft = Boolean(symbolTable.expectAliases.get(rootCallee.text).isSoft);
    }
  } else if (
    ts.isPropertyAccessExpression(rootCallee) &&
    ts.isIdentifier(rootCallee.expression) &&
    (rootCallee.expression.text === 'expect' || symbolTable?.expectAliases?.has(rootCallee.expression.text)) &&
    (rootCallee.name.text === 'soft' || rootCallee.name.text === 'poll')
  ) {
    isExpect = true;
    const aliasSoft = ts.isIdentifier(rootCallee.expression) && Boolean(symbolTable?.expectAliases?.get(rootCallee.expression.text)?.isSoft);
    isSoft = aliasSoft || rootCallee.name.text === 'soft';
    isPoll = rootCallee.name.text === 'poll';
  }

  if (!isExpect) return null;

  return {
    kind: 'expect',
    matcher,
    actualNode: cur.arguments[0] || null,
    expectedNode: callNode.arguments[0] || null,
    matcherArgs: [...callNode.arguments],
    isSoft,
    isPoll,
    isNegated,
  };
}

/**
 * Classifies an AST expect chain on the S0..S5 strength lattice (`WU-05`, `AST Gate v2.2`).
 * @param {any} ts @param {any} sf @param {any} chain @param {string} rawText
 * @param {{ symbolTable?: any, testTitle?: string | null, customMatchers?: Record<string, number> }} [opts]
 */
export function classifyExpectChainAst(ts, sf, chain, rawText, opts = {}) {
  const { symbolTable = null, testTitle = null, customMatchers = null } = opts;

  if (chain.kind === 'domainHelper') {
    const extraArgs = (chain.matcherArgs || []).slice(1);
    const extraArgsText = extraArgs.map((/** @type {any} */ a) => (a ? a.getText(sf) : '')).join(' ');
    /** @type {number[]} */
    let statusCodes = [];
    if (chain.matcher === 'expectApiContract' && extraArgs.length > 0) {
      const arg1 = unwrapExpr(ts, extraArgs[0]);
      if (arg1 && ts.isNumericLiteral(arg1)) {
        statusCodes = [Number(arg1.text)];
      } else if (arg1 && ts.isArrayLiteralExpression(arg1)) {
        statusCodes = extractNumericArray(ts, sf, arg1);
      } else if (arg1 && ts.isObjectLiteralExpression(arg1)) {
        for (const p of arg1.properties) {
          if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && /^(?:status|expectedStatus)$/.test(p.name.text)) {
            const v = unwrapExpr(ts, p.initializer);
            if (ts.isNumericLiteral(v)) statusCodes = [Number(v.text)];
            else if (ts.isArrayLiteralExpression(v)) statusCodes = extractNumericArray(ts, sf, v);
          }
        }
      }
    }
    return {
      tier: 5,
      label: 'S5-domain-contract',
      matcher: chain.matcher,
      isSoft: false,
      isNegated: false,
      isTautology: false,
      isSelfReferential: false,
      isVacuous: false,
      isAriaSnapshot: false,
      implicitCountCredit: false,
      hasApiSchema: chain.matcher === 'expectApiContract' ? /\b(?:schema|openApi)\s*:/.test(extraArgsText) : false,
      screenshotOptions: null,
      isStatusCheck: statusCodes.length > 0,
      statusCodes,
      isStatusRangeCheck: statusCodes.length > 1,
      numericExpected: statusCodes.length === 1 ? statusCodes[0] : null,
      actualExpr: '',
      expectedArg: '',
      raw: rawText,
    };
  }

  const matcher = chain.matcher;
  const actualExpr = chain.actualNode ? chain.actualNode.getText(sf).trim() : '';
  const expectedArg = chain.expectedNode ? chain.expectedNode.getText(sf).trim() : '';
  const pollReturns = chain.isPoll ? extractCallbackReturnExprs(ts, chain.actualNode) : [];
  const isConstantActual = chain.isPoll && pollReturns.length > 0
    ? pollReturns.every((r) => isConstantExpressionAst(ts, sf, r, symbolTable, testTitle))
    : isConstantExpressionAst(ts, sf, chain.actualNode, symbolTable, testTitle);

  // For a finite allowlist the observation is the matcher argument (a field of the
  // validated response). Constant-vs-constant membership still gets no credit.
  const actual = chain.actualNode && unwrapExpr(ts, chain.actualNode);
  const expected = chain.expectedNode && unwrapExpr(ts, chain.expectedNode);
  let responseMembership = false;
  if (isConstantActual && matcher === 'toContain' && !chain.isNegated && actual &&
      ts.isArrayLiteralExpression(actual) && actual.elements.length && expected &&
      ts.isPropertyAccessExpression(expected) && ts.isIdentifier(expected.expression)) {
    const init = symbolTable?.getConstInit(testTitle, expected.expression.text);
    const value = init && unwrapExpr(ts, init);
    const call = value && ts.isAwaitExpression(value) ? unwrapExpr(ts, value.expression) : null;
    responseMembership = Boolean(call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) &&
      call.expression.text === 'expectApiContract' && symbolTable.trustedHelperImports.has(call.expression.text));
  }
  if (isConstantActual && !responseMembership) {
    return {
      tier: 0,
      label: 'S0-tautology',
      matcher,
      isSoft: chain.isSoft,
      isNegated: chain.isNegated,
      isTautology: true,
      isSelfReferential: false,
      isVacuous: false,
      isAriaSnapshot: false,
      implicitCountCredit: false,
      hasApiSchema: false,
      screenshotOptions: null,
      isStatusCheck: false,
      statusCodes: [],
      isStatusRangeCheck: false,
      numericExpected: null,
      actualExpr,
      expectedArg,
      raw: rawText,
    };
  }

  const expArgs = chain.matcherArgs?.length ? chain.matcherArgs : chain.expectedNode ? [chain.expectedNode] : [];
  const expInfo = inspectMatcherExpectedArgAst(ts, sf, matcher, expArgs, chain.actualNode, symbolTable, testTitle);

  if (expInfo.isSelfReferential || expInfo.isVacuous) {
    return {
      tier: 0,
      label: expInfo.isSelfReferential ? 'S0-self-referential-oracle' : 'S0-vacuous-matcher',
      matcher,
      isSoft: chain.isSoft,
      isNegated: chain.isNegated,
      isTautology: true,
      isSelfReferential: expInfo.isSelfReferential,
      isVacuous: expInfo.isVacuous,
      isAriaSnapshot: false,
      implicitCountCredit: false,
      hasApiSchema: false,
      screenshotOptions: null,
      isStatusCheck: false,
      statusCodes: [],
      isStatusRangeCheck: false,
      numericExpected: expInfo.numericValue,
      actualExpr,
      expectedArg,
      raw: rawText,
    };
  }

  let baseTier = 3;
  let label = 'S3-other';
  let consolidatedFieldCount = 0;

  if (expInfo.isNonEmptyRegex) {
    baseTier = 1;
    label = 'S1-nonempty-regex';
  } else if (S5_EXACT_MATCHERS.has(matcher)) {
    if ((matcher === 'toHaveText' || matcher === 'toHaveURL') && expInfo.isRegex) {
      baseTier = 3;
      label = 'S3-regex-match';
    } else if (
      matcher === 'toBe' &&
      /^(true|false)$/.test(expectedArg) &&
      (isBooleanComparisonOrIncludesAst(ts, chain.actualNode) ||
        (!/\.(status|ok|isDisabled|isChecked|isVisible)\b/.test(actualExpr) &&
          !/\bArray\.isArray\b|\btypeof\b/.test(actualExpr)))
    ) {
      baseTier = 2;
      label = 'S2-boolean-check';
    } else if (
      matcher === 'toBe' &&
      /\bevaluate\s*\(/.test(actualExpr) &&
      /\b(?:activeElement|nodeName|tagName|checked|disabled|hidden|focused)\b/.test(actualExpr)
    ) {
      baseTier = 3;
      label = 'S3-dom-eval-probe';
    } else {
      baseTier = 5;
      label = 'S5-exact';
    }
  } else if (S4_STRUCTURAL_MATCHERS.has(matcher)) {
    baseTier = matcher === 'toHaveTitle' && expInfo.isRegex ? 3 : 4;
    label = matcher === 'toHaveTitle' && expInfo.isRegex ? 'S3-regex-title' : 'S4-structural';
  } else if (S3_PARTIAL_MATCHERS.has(matcher)) {
    baseTier = 3;
    label = 'S3-partial';
  } else if (S3_WEB_FIRST_STATE_MATCHERS.has(matcher)) {
    baseTier = 3;
    label = 'S3-web-first-state';
  } else if (S2_STATE_MATCHERS.has(matcher)) {
    baseTier = 2;
    label = 'S2-state';
  } else if (S1_WEAK_MATCHERS.has(matcher)) {
    baseTier = 1;
    label = 'S1-weak';
  } else {
    const customDomain = classifyCustomDomainMatcherAst(ts, matcher, chain, expArgs, customMatchers);
    if (customDomain) {
      baseTier = customDomain.baseTier;
      label = customDomain.label;
      consolidatedFieldCount = customDomain.consolidatedFieldCount;
    }
  }

  const finalTier = chain.isNegated ? Math.max(1, baseTier - 2) : baseTier;
  if (chain.isNegated) label = `S${finalTier}-negated(${matcher})`;
  const statusMeta = extractStatusOracleMeta(ts, sf, matcher, chain, symbolTable, testTitle);

  return {
    tier: finalTier,
    label,
    matcher,
    isSoft: chain.isSoft,
    isNegated: chain.isNegated,
    isTautology: false,
    isSelfReferential: false,
    isVacuous: false,
    isAriaSnapshot: matcher === 'toMatchAriaSnapshot',
    consolidatedFieldCount,
    implicitCountCredit:
      matcher === 'toHaveText' && Boolean(chain.expectedNode && ts.isArrayLiteralExpression(unwrapExpr(ts, chain.expectedNode))),
    hasApiSchema: false,
    screenshotOptions:
      matcher === 'toHaveScreenshot' || matcher === 'toMatchSnapshot' ? extractScreenshotTolerances(ts, sf, expArgs) : null,
    isStatusCheck: statusMeta.isStatusCheck,
    statusCodes: statusMeta.statusCodes,
    isStatusRangeCheck: statusMeta.isStatusRangeCheck,
    numericExpected: expInfo.numericValue,
    actualExpr,
    expectedArg,
    raw: rawText,
  };
}

/**
 * Classifies an assertion statement or expression on the S0..S5 strength lattice.
 * @param {string} stmt @param {string} [qaDir]
 */
export function classifyAssertionStatement(stmt, qaDir) {
  const clean = String(stmt || '').trim();
  const ts = resolveTypeScriptCompiler(qaDir);
  if (ts && clean) {
    try {
      const wrapped = `async function __expr__() {\n${clean}\n}`;
      const sf = ts.createSourceFile('__stmt__.ts', wrapped, ts.ScriptTarget.Latest, true);
      /** @type {any} */
      let found = null;
      /** @param {any} node */
      const visit = (node) => {
        if (found) return;
        if (ts.isCallExpression(node)) {
          const chain = extractExpectChainFromCall(ts, sf, node);
          if (chain) {
            found = classifyExpectChainAst(ts, sf, chain, clean);
            return;
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      if (found) return found;
    } catch {
      // fallback below
    }
  }

  const isSoft = /\bexpect\.soft\s*\(/.test(clean);
  if (/\b(?:expectAccessible|expectPerformanceBudget|expectApiContract)\s*\(/.test(clean)) {
    return { tier: 5, label: 'S5-domain-contract', matcher: 'domainHelper', isSoft, isNegated: false, isTautology: false, raw: clean };
  }
  const expMatch =
    /\bexpect(?:\.(?:soft|poll))?\s*\(\s*([\s\S]*?)\s*\)\s*(\.\s*not\s*)?\.\s*([a-zA-Z0-9_]+)\s*\(([\s\S]*?)\)/.exec(clean);
  if (!expMatch) {
    return { tier: 3, label: 'S3-custom-helper', matcher: 'custom', isSoft, isNegated: false, isTautology: false, raw: clean };
  }
  const actualExpr = expMatch[1].trim().replace(/^\(+|\)+$/g, '').trim();
  const isNegated = Boolean(expMatch[2]);
  const matcher = expMatch[3].trim();
  const expectedArg = expMatch[4].trim();
  if (
    /^(true|false|null|undefined|NaN|\d[\d_.]*|'[^']*'|"[^"]*"|`[^`$]*`|\{\s*\}|\[\s*\])$/.test(actualExpr) ||
    /^(true|false|null|undefined|\d+)\s*,/.test(actualExpr)
  ) {
    return { tier: 0, label: 'S0-tautology', matcher, isSoft, isNegated, isTautology: true, expectedArg, actualExpr, raw: clean };
  }
  const baseTier = S5_EXACT_MATCHERS.has(matcher) ? 5 : S4_STRUCTURAL_MATCHERS.has(matcher) ? 4 : S3_PARTIAL_MATCHERS.has(matcher) || S3_WEB_FIRST_STATE_MATCHERS.has(matcher) ? 3 : S2_STATE_MATCHERS.has(matcher) ? 2 : S1_WEAK_MATCHERS.has(matcher) ? 1 : 3;
  const finalTier = isNegated ? Math.max(1, baseTier - 2) : baseTier;
  return { tier: finalTier, label: isNegated ? `S${finalTier}-negated` : `S${finalTier}`, matcher, isSoft, isNegated, isTautology: false, expectedArg, actualExpr, raw: clean };
}

/** @param {string[]} assertPatterns @returns {RegExp} */
export function buildAssertRegex(assertPatterns) {
  const safePatterns = assertPatterns.filter((p) => p && p !== '*');
  if (safePatterns.length === 0) return /\bexpect\s*\(/;
  const parts = safePatterns.map((pat) => {
    const escaped = pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-zA-Z0-9_$]*');
    return `\\b${escaped}\\s*\\(`;
  });
  return new RegExp(parts.join('|'));
}

/** @param {string[] | undefined} assertFunctionNames @returns {(fnName: string) => boolean} */
export function buildCustomAssertNameMatcher(assertFunctionNames) {
  const customPatterns = (assertFunctionNames || [])
    .filter((p) => p && p !== '*' && p !== 'expect' && p !== 'expect*')
    .map((pat) => {
      const escaped = pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-zA-Z0-9_$]*');
      return new RegExp(`^${escaped}$`);
    });
  return (fnName) => customPatterns.some((re) => re.test(fnName));
}
