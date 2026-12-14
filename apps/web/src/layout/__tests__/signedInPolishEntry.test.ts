/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const main = readFileSync(resolve(__dirname, '../../main.tsx'), 'utf8');
const shell = readFileSync(resolve(__dirname, '../V2Shell.tsx'), 'utf8');

describe('signed-in polish stays off the login entry and dead DOM observers stay removed', () => {
  it('does not import or mount legacy DOM observers or obsolete V1 polish stylesheets', () => {
    expect(main).not.toMatch(/ApplicantProfilePolish|CollapseInitialMatchSkills/);
    expect(main).not.toMatch(/CommandCenterPolish\.css|ApplicantProfilePolish\.css/);
    expect(shell).not.toMatch(/ApplicantProfilePolish|CollapseInitialMatchSkills/);
    expect(shell).not.toMatch(/CommandCenterPolish\.css|ApplicantProfilePolish\.css/);
  });
});
