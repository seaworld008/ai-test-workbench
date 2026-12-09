// @ts-check
import { RESERVED_WEAK_MATCHERS } from '../../core/config.mjs';
import { unwrapExpr } from './ts-loader.mjs';

/** @param {any} ts @param {any} sf @param {any} rawNode */
export function extractNumericArray(ts, sf, rawNode) {
  const n = rawNode ? unwrapExpr(ts, rawNode) : null;
  if (!n || !ts.isArrayLiteralExpression(n)) return [];
  /** @type {number[]} */
  const out = [];
  for (const el of n.elements) {
    const u = unwrapExpr(ts, el);
    if (ts.isNumericLiteral(u)) out.push(Number(u.text));
  }
  return out;
}

/** @param {any} ts @param {any} sf @param {string} matcher @param {any} chain @param {any} [symbolTable] @param {string | null} [testTitle] */
export function extractStatusOracleMeta(ts, sf, matcher, chain, symbolTable = null, testTitle = null) {
  const actUnwrapped = chain.actualNode ? unwrapExpr(ts, chain.actualNode) : null;
  const expUnwrappedRaw = chain.expectedNode ? unwrapExpr(ts, chain.expectedNode) : null;
  const expUnwrapped =
    expUnwrappedRaw && ts.isIdentifier(expUnwrappedRaw) && symbolTable?.getConstInit
      ? unwrapExpr(ts, symbolTable.getConstInit(testTitle, expUnwrappedRaw.text) || expUnwrappedRaw)
      : expUnwrappedRaw;
  const actText = actUnwrapped ? actUnwrapped.getText(sf) : '';
  const expText = expUnwrapped ? expUnwrapped.getText(sf) : '';
  const isActStatusVar = Boolean(
    actUnwrapped && ts.isIdentifier(actUnwrapped) && symbolTable?.isStatusVar?.(testTitle, actUnwrapped.text)
  );
  const isExpStatusVar = Boolean(
    expUnwrappedRaw && ts.isIdentifier(expUnwrappedRaw) && symbolTable?.isStatusVar?.(testTitle, expUnwrappedRaw.text)
  );
  const isActStatus =
    isActStatusVar || /\.status\s*(?:\(\s*\))?$/.test(actText.trim()) || /^(?:res|response)?status(?:Code)?$/i.test(actText.trim());
  const isExpStatus =
    isExpStatusVar || /\.status\s*(?:\(\s*\))?$/.test(expText.trim()) || /^(?:res|response)?status(?:Code)?$/i.test(expText.trim());

  /** @type {number[]} */
  let statusCodes = [];
  let isStatusRangeCheck = false;

  // Detect century/digit obfuscation (`String(res.status())[0]`, `res.status().toString()[0]`, `Math.floor(res.status() / 100)`) (`G2-F10`)
  const actRefsStatus = /\.status\b/.test(actText) || (symbolTable?.isStatusVar && /\b([A-Za-z_$][\w$]*)\b/.test(actText) &&
    (actText.match(/\b[A-Za-z_$][\w$]*\b/g) || []).some((/** @type {string} */ id) => symbolTable.isStatusVar(testTitle, id)));
  const isCenturySlice =
    !isActStatus &&
    actRefsStatus &&
    (/(?:String\s*\([^)]*\)|\.toString\s*\(\s*\))\s*(?:\[\s*0\s*\]|\.startsWith\s*\()/.test(actText) ||
      /(?:Math\.(?:floor|trunc)|parseInt)\s*\([^)]*\/\s*100\b/.test(actText));

  if (isActStatus) {
    if (expUnwrapped && ts.isNumericLiteral(expUnwrapped)) {
      statusCodes = [Number(expUnwrapped.text)];
      if (/^toBe(?:Less|Greater)Than/.test(matcher)) isStatusRangeCheck = true;
    } else if (expUnwrapped && ts.isArrayLiteralExpression(expUnwrapped)) {
      statusCodes = extractNumericArray(ts, sf, expUnwrapped);
    }
  } else if (isCenturySlice) {
    isStatusRangeCheck = true;
    const digit =
      expUnwrapped && (ts.isStringLiteral(expUnwrapped) || ts.isNumericLiteral(expUnwrapped))
        ? Number(String(expUnwrapped.text).trim())
        : NaN;
    if (digit >= 1 && digit <= 5) statusCodes = [digit * 100];
  } else if (matcher === 'toContain' && isExpStatus) {
    statusCodes = extractNumericArray(ts, sf, chain.actualNode);
  } else if (matcher === 'toBe' && /^(true|false)$/.test(expText.trim()) && actRefsStatus) {
    if (actUnwrapped && ts.isBinaryExpression(actUnwrapped)) {
      isStatusRangeCheck = true;
    } else if (actUnwrapped && ts.isCallExpression(actUnwrapped)) {
      statusCodes = extractNumericArray(ts, sf, actUnwrapped.expression?.expression);
    }
  }

  return {
    isStatusCheck: isActStatus || isCenturySlice || (matcher === 'toContain' && isExpStatus) || isStatusRangeCheck || statusCodes.length > 0,
    statusCodes,
    isStatusRangeCheck: isStatusRangeCheck || statusCodes.length > 1,
  };
}

/** @param {any} ts @param {any} sf @param {any} args */
export function extractScreenshotTolerances(ts, sf, args) {
  /** @type {Record<string, number>} */
  const opts = {};
  for (const arg of args || []) {
    const u = unwrapExpr(ts, arg);
    if (!u || !ts.isObjectLiteralExpression(u)) continue;
    for (const p of u.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const k = ts.isIdentifier(p.name) ? p.name.text : ts.isStringLiteral(p.name) ? p.name.text : '';
      const v = unwrapExpr(ts, p.initializer);
      if (['maxDiffPixelRatio', 'maxDiffPixels', 'threshold'].includes(k) && ts.isNumericLiteral(v)) {
        opts[k] = Number(v.text);
      }
    }
  }
  return Object.keys(opts).length > 0 ? opts : null;
}

/** @param {any} ts @param {any} rawNode @returns {number} */
function countNonEmptyTemplateLines(ts, rawNode) {
  let n = rawNode ? unwrapExpr(ts, rawNode) : null;
  if (!n) return 0;
  // Unwrap asymmetric matcher wrappers like `expect.stringContaining(\`...\`)`
  if (
    ts.isCallExpression(n) &&
    ts.isPropertyAccessExpression(n.expression) &&
    /^(?:stringContaining|stringMatching)$/.test(n.expression.name.text) &&
    n.arguments.length >= 1
  ) {
    n = unwrapExpr(ts, n.arguments[0]);
  }
  if (!n) return 0;
  let text = '';
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
    text = String(n.text || '');
  } else if (ts.isTemplateExpression(n)) {
    const parts = [String(n.head?.text || '')];
    for (const span of n.templateSpans || []) {
      parts.push('${expr}', String(span.literal?.text || ''));
    }
    text = parts.join('');
  } else {
    return 0;
  }
  return text.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
}

/** @param {any} ts @param {any} rawNode @returns {boolean} */
function isMeaningfulObjectPropValue(ts, rawNode) {
  const n = rawNode ? unwrapExpr(ts, rawNode) : null;
  if (!n) return false;
  if (n.kind === ts.SyntaxKind.UndefinedKeyword || n.kind === ts.SyntaxKind.NullKeyword) return false;
  if (ts.isIdentifier(n) && n.text === 'undefined') return false;
  if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text === '') return false;
  if (ts.isObjectLiteralExpression(n) && n.properties.length === 0) return false;
  if (ts.isArrayLiteralExpression(n) && n.elements.length === 0) return false;
  return true;
}

/**
 * Classifies unknown custom domain matchers (`toHave*` / `toMatch*`) and governance-locked
 * `aitest.config.json#customMatchers` entries on the S0..S5 lattice (`AST Gate v2.2`).
 * - Refuses to elevate empty-arg or empty-object `{}` calls (capped at `S1` so downgrades are always caught).
 * - Grants `S4` + `consolidatedFieldCount` (capped `<= 3`) for positive structured object (`>= 2` meaningful fields)
 *   or multiline structured template (`>= 3` non-empty lines) matchers.
 *
 * @param {any} ts
 * @param {string} matcher
 * @param {{ isNegated: boolean }} chain
 * @param {any[]} expArgs
 * @param {Record<string, number> | null | undefined} customMatchers
 * @returns {{ baseTier: number, label: string, consolidatedFieldCount: number } | null}
 */
export function classifyCustomDomainMatcherAst(ts, matcher, chain, expArgs, customMatchers) {
  const rawConfigured =
    customMatchers &&
    Object.prototype.hasOwnProperty.call(customMatchers, matcher) &&
    !RESERVED_WEAK_MATCHERS.has(matcher)
      ? customMatchers[matcher]
      : null;
  const configuredTier =
    typeof rawConfigured === 'number' && Number.isInteger(rawConfigured) && rawConfigured >= 1 && rawConfigured <= 5
      ? rawConfigured
      : null;
  const isCustomDomainShape = /^(?:toHave|toMatch)[A-Z]/.test(matcher);

  if (!isCustomDomainShape && configuredTier === null) {
    return null;
  }

  // Empty-arg custom matcher (except Playwright built-in `toMatchSnapshot()`) cannot replace stronger assertions
  if (expArgs.length === 0) {
    if (matcher === 'toMatchSnapshot') return null;
    return { baseTier: 1, label: 'S1-empty-custom-matcher', consolidatedFieldCount: 0 };
  }

  const arg0 = unwrapExpr(ts, expArgs[0]);

  // Empty object literal `{}` is never a valid structured domain assertion
  if (arg0 && ts.isObjectLiteralExpression(arg0) && arg0.properties.length === 0) {
    return { baseTier: 1, label: 'S1-empty-custom-matcher', consolidatedFieldCount: 0 };
  }

  if (!chain.isNegated && arg0) {
    if (ts.isObjectLiteralExpression(arg0)) {
      let meaningfulProps = 0;
      let hasMultilineProp = false;
      let maxPropLines = 0;
      for (const prop of arg0.properties) {
        if (ts.isPropertyAssignment(prop)) {
          if (isMeaningfulObjectPropValue(ts, prop.initializer)) {
            meaningfulProps += 1;
            const pLines = countNonEmptyTemplateLines(ts, prop.initializer);
            if (pLines > maxPropLines) maxPropLines = pLines;
            if (pLines >= 3) {
              hasMultilineProp = true;
            }
          }
        } else if (ts.isShorthandPropertyAssignment(prop) || ts.isSpreadAssignment(prop)) {
          meaningfulProps += 1;
        }
      }
      if (meaningfulProps >= 2 || (meaningfulProps === 1 && hasMultilineProp)) {
        const consolidatedFieldCount = Math.min(3, meaningfulProps + (hasMultilineProp ? 1 : 0));
        const baseTier = configuredTier !== null ? Math.max(configuredTier, 4) : 4;
        const label = configuredTier === 5 ? 'S5-custom-matcher' : 'S4-structured-custom-matcher';
        return { baseTier, label, consolidatedFieldCount };
      }
      // Single structured section key + >=2 multiline content lines preserves S4 tier without count consolidation credit
      if (meaningfulProps === 1 && maxPropLines >= 2) {
        const baseTier = configuredTier !== null ? Math.max(configuredTier, 4) : 4;
        const label = configuredTier === 5 ? 'S5-custom-matcher' : 'S4-structured-custom-matcher';
        return { baseTier, label, consolidatedFieldCount: 0 };
      }
      if (meaningfulProps === 0) {
        return { baseTier: 1, label: 'S1-empty-custom-matcher', consolidatedFieldCount: 0 };
      }
    } else {
      const multilineCount = countNonEmptyTemplateLines(ts, arg0);
      if (multilineCount >= 3) {
        const consolidatedFieldCount = Math.min(3, multilineCount >= 6 ? 3 : 2);
        const baseTier = configuredTier !== null ? Math.max(configuredTier, 4) : 4;
        const label = configuredTier === 5 ? 'S5-custom-matcher' : 'S4-structured-custom-matcher';
        return { baseTier, label, consolidatedFieldCount };
      }
    }
  }

  if (configuredTier !== null) {
    return { baseTier: configuredTier, label: `S${configuredTier}-custom-matcher`, consolidatedFieldCount: 0 };
  }

  return null;
}

/** @param {any} ts @param {any} rawNode @param {any} symbolTable @param {string | null} testTitle @returns {boolean} */
function isTrustedExpectApiContractCall(ts, rawNode, symbolTable, testTitle) {
  const value = rawNode && unwrapExpr(ts, rawNode);
  const call = value && ts.isAwaitExpression(value) ? unwrapExpr(ts, value.expression) : null;
  if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return false;
  if (call.expression.text !== 'expectApiContract') return false;
  if (!symbolTable?.trustedHelperImports?.has('expectApiContract')) return false;
  if (symbolTable.namedRouteHandlers?.has('expectApiContract')) return false;
  if (symbolTable.getStrictConstInit?.(testTitle, 'expectApiContract')) return false;
  return true;
}

/**
 * Checks whether an expression derives from a trusted `await expectApiContract(...)` binding
 * via `const` bindings/destructuring and property/element/optional-chain accesses.
 * @param {any} ts @param {any} expr @param {any} symbolTable @param {string | null} testTitle
 * @param {number} [depth] @param {Set<string>} [seen]
 * @returns {boolean}
 */
export function isTrustedResponseDerived(ts, expr, symbolTable, testTitle, depth = 0, seen = new Set()) {
  if (!expr || !symbolTable || depth > 4) return false;
  let cur = unwrapExpr(ts, expr);
  while (cur && (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur))) {
    cur = unwrapExpr(ts, cur.expression);
  }
  if (!cur || !ts.isIdentifier(cur) || seen.has(cur.text)) return false;
  const init = symbolTable.getStrictConstInit?.(testTitle, cur.text);
  if (!init) return false;
  if (isTrustedExpectApiContractCall(ts, init, symbolTable, testTitle)) return true;
  const nextSeen = new Set(seen);
  nextSeen.add(cur.text);
  return isTrustedResponseDerived(ts, init, symbolTable, testTitle, depth + 1, nextSeen);
}
