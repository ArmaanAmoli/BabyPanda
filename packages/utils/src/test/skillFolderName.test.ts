import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getSkillsFiles } from '../skill/skill';

let home: string;
let cwd: string;

function writeSkill(root: string, folder: string, frontmatter: string, body: string) {
  const dir = path.join(root, '.babypanda', 'skills', folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SKILL.md'), `---\n${frontmatter}\n---\n\n${body}\n`);
}

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'bp-home-'));
  cwd = mkdtempSync(path.join(tmpdir(), 'bp-cwd-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
});

describe('skill folder name discovery', () => {
  test('a folder whose name contains digits is discovered', async () => {
    writeSkill(cwd, 'code-review-2', 'name: code-review-2\ndescription: ok', 'Body.');

    const skills = await getSkillsFiles({ cwd, home });
    expect(skills.map((s) => s.name)).toEqual(['code-review-2']);
  });
});
