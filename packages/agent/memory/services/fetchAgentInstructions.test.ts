import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getAgentInstructions } from './fetchAgentInstructions';

let home: string;
let project: string;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'bp-agent-home-'));
  project = path.join(home, 'project');
  mkdirSync(project, { recursive: true });
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe('getAgentInstructions', () => {
  test('loads AGENTS.md when BABYPANDA.md is absent', async () => {
    writeFileSync(path.join(project, 'AGENTS.md'), 'Use the shared project instructions.');

    const instructions = await getAgentInstructions({ cwd: project, home });

    expect(instructions.map((message) => message.content)).toContain(
      'Use the shared project instructions.',
    );
  });

  test('loads only BABYPANDA.md when both instruction names exist', async () => {
    writeFileSync(path.join(project, 'BABYPANDA.md'), 'Use the BabyPanda instructions.');
    writeFileSync(path.join(project, 'AGENTS.md'), 'Use the shared project instructions.');

    const instructions = await getAgentInstructions({ cwd: project, home });
    const contents = instructions.map((message) => message.content);

    expect(contents).toContain('Use the BabyPanda instructions.');
    expect(contents).not.toContain('Use the shared project instructions.');
  });

  test('loads the applicable instruction file from each directory in the hierarchy', async () => {
    writeFileSync(path.join(home, 'AGENTS.md'), 'Home instructions.');
    writeFileSync(path.join(project, 'BABYPANDA.md'), 'Project instructions.');

    const instructions = await getAgentInstructions({ cwd: project, home });
    const contents = instructions.map((message) => message.content);

    expect(contents).toContain('Home instructions.');
    expect(contents).toContain('Project instructions.');
  });

  test('does not loop forever when the working directory is outside home', async () => {
    const outsideHome = mkdtempSync(path.join(tmpdir(), 'bp-agent-outside-'));
    try {
      writeFileSync(path.join(outsideHome, 'AGENTS.md'), 'Outside instructions.');

      const instructions = await getAgentInstructions({ cwd: outsideHome, home });

      expect(instructions.map((message) => message.content)).toContain('Outside instructions.');
    } finally {
      rmSync(outsideHome, { recursive: true, force: true });
    }
  });
});
