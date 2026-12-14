/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (fromHere: string) => readFileSync(resolve(__dirname, fromHere), 'utf8');

const tokens = read('../tokens-v2.css');
const themeTokens = read('../tokens.css');
const primitives = read('../../components/v2/v2-primitives.css');
const glass = read('../glass-neo.css');
const pages = read('../../pages/PageEnhancementsV2.css');
const jobs = read('../../v2/pages/jobs.css');
const polish = read('../polish.css');
const main = read('../../main.tsx');
const shell = read('../../layout/V2Shell.tsx');

function ruleBody(css: string, selector: string): string {
  const escaped = selector
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  return css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
}

describe('Apple layered glass rollout tokens', () => {
  it('defines translucent glass surfaces and Apple radii', () => {
    expect(tokens).toMatch(/--rf2-glass:\s*var\(--glass\)/);
    expect(tokens).toMatch(/--rf2-glass-card:\s*var\(--glass\)/);
    expect(tokens).toMatch(/--rf2-radius-control:\s*12px/);
    expect(tokens).toMatch(/--rf2-radius-kpi:\s*18px/);
    expect(tokens).toMatch(/--rf2-radius-card:\s*20px/);
    expect(tokens).toMatch(/--rf2-radius-pill:\s*999px/);
  });

  it('zeros fast motion when the user prefers reduced motion', () => {
    const block = tokens.match(/@media \(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(block).toMatch(/--rf2-motion-fast:\s*0ms/);
  });
});

describe('layered glass containers preserve performance and reduced-transparency fallback', () => {
  it('keeps shared select menus opaque in both themes', () => {
    expect(themeTokens.match(/--color-menu-surface:\s*#[\da-f]{6};/gi)).toHaveLength(2);
    const menu = ruleBody(tokens, '.rf2-select__menu');
    expect(menu).toContain('background: var(--color-menu-surface)');
    expect(menu).not.toContain('backdrop-filter');
    expect(primitives).not.toMatch(/\.rf2-select__menu\s*\{[^}]*background/);
  });

  it('applies blur(22px) saturate(1.6) to shell cards and clears blur on reduced transparency', () => {
    expect(glass).toMatch(/backdrop-filter:\s*blur\(22px\)\s+saturate\(1\.6\)/);
    expect(glass).toMatch(/background:\s*var\(--rf2-glass\)/);
    expect(ruleBody(glass, "[data-ui='v2'] .rf2-shell__content .rf2-col")).toMatch(/background:\s*var\(--rf2-glass\)/);
    expect(glass).toMatch(/@media \(prefers-reduced-transparency:\s*reduce\)[\s\S]*backdrop-filter:\s*none/);
  });

  it('keeps small pipeline and job cards fast without per-row blur', () => {
    expect(jobs).not.toMatch(/backdrop-filter:\s*blur\(12px\)/);
    expect(ruleBody(jobs, "[data-ui='v2'] .rf2-jcard")).not.toMatch(/backdrop-filter/);
    expect(ruleBody(jobs, "[data-ui='v2'] .rf2-pipeline .rf2-kcard")).not.toMatch(/backdrop-filter/);
  });

  it('never leaks circular 36px icon-button sizing onto .rf2-panel or card containers in jobs.css', () => {
    expect(jobs).not.toMatch(/\.rf2-open__kpi,\s*(?:\/\*[\s\S]*?\*\/\s*)?\[data-ui='v2'\]\s*\.rf2-jobstatus-icon/);
    // Inspect every rule, including later groups which override the base panel.
    const rules = jobs.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g);
    for (const [, selectors, declarations] of rules) {
      if (selectors.split(',').some((s) => /\.rf2-(panel|kpi|kcard|jcard|open__kpi)$/.test(s.trim()))) {
        expect(declarations, selectors).not.toMatch(/(?:^|;)\s*(?:width|height):\s*36px/);
      }
    }
  });
});

describe('Apple glass shell header action and hero surfaces', () => {
  it('keeps metric and elevated card hover calm without decorative hero blur orbs', () => {
    const hero = ruleBody(pages, '.rf-page-hero');
    const orb = ruleBody(pages, '.rf-page-hero::after');
    expect(hero).toMatch(/box-shadow:/);
    expect(orb).toMatch(/display:\s*none/);
    expect(orb).not.toMatch(/blur\(/);
  });

  it('styles the header action as a primary gradient pill and skips page entrance', () => {
    expect(ruleBody(polish, '.header-new-action')).toMatch(/border-radius:\s*999px/);
    expect(ruleBody(polish, '.header-new-action')).toMatch(/background:\s*var\(--rf2-btn-primary-bg/);
    expect(ruleBody(polish, '.header-new-action:hover')).toMatch(/translateY\(-1px\)/);
    expect(ruleBody(polish, '.rf-page')).toMatch(/animation:\s*none/);
  });
});

describe('signed-in polish stays off the login entry', () => {
  it('does not import or mount profile polish from the login entry', () => {
    expect(main).not.toMatch(/ApplicantProfilePolish|CollapseInitialMatchSkills/);
    expect(main).not.toMatch(/CommandCenterPolish\.css|ApplicantProfilePolish\.css/);
  });

  it('mounts that polish from the signed-in shell', () => {
    expect(shell).toContain('<ApplicantProfilePolish />');
    expect(shell).toContain('<CollapseInitialMatchSkills />');
    expect(shell).toContain('CommandCenterPolish.css');
    expect(shell).toContain('ApplicantProfilePolish.css');
  });
});
