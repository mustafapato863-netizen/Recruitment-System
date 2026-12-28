/// <reference types="node" />
// Node types for this test only (they used to arrive via a deleted v1 test).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../v2-primitives.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// Only split the top-level selector list: commas inside :is() / :not()
// and quoted attribute values are not separate CSS rules.
function selectorList(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') { i += 1; continue; }
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '(' || ch === '[') {
      depth += 1;
    } else if (ch === ')' || ch === ']') {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

const isScoped = (selector: string) =>
  /^(?:html(?:\.dark)?)?\[data-ui=(?:'v2'|"v2")\](?=$|[\s.#[:>+~])/.test(selector);

describe('v2 primitives CSS scoping (flag-off parity)', () => {
  it('every rule is scoped to [data-ui=v2]', () => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    try {
      expect(style.sheet).not.toBeNull();
      const selectors: string[] = [];
      const walk = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
          if (rule.type === CSSRule.STYLE_RULE) selectors.push((rule as CSSStyleRule).selectorText);
          else if ('cssRules' in rule && rule.type !== CSSRule.KEYFRAMES_RULE) walk((rule as CSSGroupingRule).cssRules);
        }
      };
      walk(style.sheet!.cssRules);
      expect(selectors.length).toBeGreaterThan(150);
      for (const sel of selectors) for (const part of selectorList(sel)) {
        expect(isScoped(part), `Unscoped selector: ${part}`).toBe(true);
      }
    } finally {
      style.remove();
    }
  });

  it('allows scoped dark-theme and functional selectors but rejects a truly unscoped branch', () => {
    expect(selectorList("html.dark[data-ui='v2'] :is(.header, .footer), [data-ui='v2'] .body").every(isScoped)).toBe(true);
    expect(selectorList("[data-ui='v2'] :is(.header, .footer), .outside").every(isScoped)).toBe(false);
    expect(isScoped(":is([data-ui='v2'], .outside) .header")).toBe(false);
  });

  it('uses no literal hex colours (tokens only)', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it('respects reduced motion', () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
  });

  it('is not imported by the product app entry', () => {
    const app = readFileSync(resolve(__dirname, '../../../App.tsx'), 'utf8');
    const main = readFileSync(resolve(__dirname, '../../../main.tsx'), 'utf8');
    expect(app + main).not.toMatch(/components\/v2/);
  });
});

describe('drawer title type token', () => {
  it('uses the 16px semibold drawer title step', () => {
    const rule = css.match(/\.rf2-drawer__title\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('font-size: var(--rf2-text-drawer-title)');
    expect(rule).toContain('line-height: var(--rf2-leading-drawer-title)');
    expect(rule).toContain('font-weight: var(--rf2-weight-drawer-title)');
    expect(rule).not.toMatch(/\d+px/);
    const tokens = readFileSync(resolve(__dirname, '../../../styles/tokens-v2.css'), 'utf8');
    expect(tokens).toMatch(/--rf2-text-drawer-title:\s*16px/);
    expect(tokens).toMatch(/--rf2-leading-drawer-title:\s*22px/);
    expect(tokens).toMatch(/--rf2-weight-drawer-title:\s*600/);
  });
});
