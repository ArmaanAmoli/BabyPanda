import fs from 'fs';
import os, { homedir } from 'os';
import path from 'path';
import { getMatchingFolders } from '../getMatchingFolders';
import { getYamlHeaders } from '../getYAMLHeaders';
import { z } from 'zod';
import skillsInstructions from './SKILLS.md' with { type: 'text' };
import type { AddSkill } from '@baby-panda/types';

// Must stay in sync with the `name` regex of AddSkillSchema in
// @baby-panda/types: a folder the addSkill tool can create must also be
// discoverable here, otherwise the skill is written but stays invisible.
const skillFoldersNameRegex = /^[a-z]+(-+[a-z0-9]+)*$/;

// `arguments` / `argument-hint` are accepted both as plain strings
// ("name type", "[name] [type]") and as YAML flow sequences, so both shapes
// are normalized to strings.
const stringOrList = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((value) => {
    if (value == null) return undefined;
    return Array.isArray(value) ? value.join(' ') : value;
  });

const SkillHeadersSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'lowercase, digits, single hyphens only'),
  description: z.string().nonempty(),
  arguments: stringOrList,
  'argument-hint': stringOrList,
  'disable-model-invocation': z.boolean().optional().default(false),
});

export type SkillSource = 'global' | 'project';

export interface SkillFile {
  name: string;
  description: string;
  filePath: string;
  source: SkillSource;
  /** Positional argument names declared in the frontmatter, in order. */
  arguments?: string[];
  /** Display string for the declared arguments, e.g. "[name] [type]". */
  argumentHint?: string;
  /** When true the skill is user-only: hidden from the agent and readSkill. */
  disableModelInvocation: boolean;
}

export interface SkillDirs {
  cwd: string;
  home: string;
}

function defaultDirs(): SkillDirs {
  return { cwd: process.cwd(), home: os.homedir() };
}

async function scanSkillDir(dir: string, source: SkillSource): Promise<SkillFile[]> {
  const exists = fs.existsSync(dir) && fs.lstatSync(dir).isDirectory();
  if (!exists) {
    return [];
  }
  const skillFolders = await getMatchingFolders(dir, skillFoldersNameRegex);
  const skillFiles = await Promise.all(
    skillFolders.map(async (folder) => {
      const filePath = path.join(folder, 'SKILL.md');
      try {
        await fs.promises.access(filePath);
        const schemaCheck = await getYamlHeaders(SkillHeadersSchema, filePath);
        if (!schemaCheck.success) return null;
        const {
          name,
          description,
          arguments: args,
          'argument-hint': hint,
          'disable-model-invocation': disable,
        } = schemaCheck.headers;
        return {
          name,
          description,
          filePath,
          source,
          arguments: args ? args.split(/\s+/).filter(Boolean) : undefined,
          argumentHint: hint,
          disableModelInvocation: disable,
        } as SkillFile;
      } catch {
        return null;
      }
    }),
  );
  return skillFiles.filter((item): item is SkillFile => item !== null);
}

/**
 * Lists every discoverable skill from BabyPanda's native locations and the
 * shared Agent Skills convention:
 *
 * - global: `~/.agents/skills` and `~/.babypanda/skills`
 * - project: `<cwd>/.agents/skills` and `<cwd>/.babypanda/skills`
 *
 * Project skills shadow global skills. Within one scope, BabyPanda's native
 * `.babypanda/skills` directory shadows the shared `.agents/skills` directory.
 */
export async function getSkillsFiles(dirs: Partial<SkillDirs> = {}): Promise<SkillFile[]> {
  const { cwd, home } = { ...defaultDirs(), ...dirs };
  const globalSharedSkills = await scanSkillDir(path.join(home, '.agents', 'skills'), 'global');
  const globalNativeSkills = await scanSkillDir(path.join(home, '.babypanda', 'skills'), 'global');
  const projectSharedSkills = await scanSkillDir(path.join(cwd, '.agents', 'skills'), 'project');
  const projectNativeSkills = await scanSkillDir(path.join(cwd, '.babypanda', 'skills'), 'project');
  const byName = new Map<string, SkillFile>();
  for (const skill of [
    ...globalSharedSkills,
    ...globalNativeSkills,
    ...projectSharedSkills,
    ...projectNativeSkills,
  ]) {
    byName.set(skill.name, skill); // the last matching tier wins
  }
  return [...byName.values()];
}

/**
 * Resolves a single skill by name with project-tier precedence.
 */
export async function getSkillByName(
  name: string,
  dirs: Partial<SkillDirs> = {},
): Promise<SkillFile | null> {
  const skills = await getSkillsFiles(dirs);
  return skills.find((skill) => skill.name === name) ?? null;
}

/**
 * Reads a SKILL.md file and returns only the markdown body (YAML frontmatter
 * stripped).
 */
export async function readSkillBody(filePath: string): Promise<string> {
  const result = await getYamlHeaders(SkillHeadersSchema, filePath);
  if (!result.success) {
    throw new Error(`Invalid SKILL.md frontmatter: ${filePath}`);
  }
  return result.content;
}

/**
 * Substitutes positional `$<arg>` placeholders in a skill body. Tokens from
 * `args` are assigned to `argNames` in order; tokens beyond the declared
 * arguments are returned as `leftover` (the user's actual message). Missing
 * arguments leave the `$placeholder` untouched.
 */
export function applySkillArguments(
  body: string,
  argNames: string[],
  args: string,
): { content: string; leftover: string } {
  const tokens = args.split(/\s+/).filter((token) => token.length > 0);
  let content = body;
  argNames.forEach((argName, index) => {
    const token = tokens[index];
    if (token === undefined) return; // missing arg: keep the placeholder as-is
    content = content.split(`$${argName}`).join(token);
  });
  const leftover = tokens.slice(argNames.length).join(' ');
  return { content, leftover };
}

/**
 * Wraps a skill body in the `<skill>` tag so the model can recognize
 * user-injected skill instructions (the tag is explained in the system
 * instructions).
 */
export function wrapSkillContent(name: string, body: string): string {
  return `<skill name="${name}">\n${body}\n</skill>`;
}

export async function getSkillsInstructions(): Promise<string> {
  // Embedded rather than read from disk: a compiled binary has no real
  // directory to resolve `__dirname` against, so a runtime read of this file
  // fails with ENOENT inside Bun's virtual filesystem.
  return skillsInstructions;
}

class SkillAlreadyExistError extends Error {}
class PathExistButNotDirectory extends Error {}

export async function writeSkill({
  name,
  description,
  content,
  isGlobal,
  disableModelInvocation,
}: AddSkill): Promise<boolean> {
  const globalPath = isGlobal
    ? path.join(homedir(), '.babypanda', 'skills')
    : path.join(process.cwd(), '.babypanda', 'skills');
  const skillPathExists = await fs.promises.exists(globalPath);
  // lstat is only valid when the path exists: on a fresh install the skills
  // dir does not exist yet and an unconditional lstat would throw ENOENT.
  const skillPathIsDir = skillPathExists && (await fs.promises.lstat(globalPath)).isDirectory();

  if (!skillPathExists) {
    await fs.promises.mkdir(globalPath, { recursive: true });
  } else if (!skillPathIsDir) {
    throw new PathExistButNotDirectory(`${globalPath} is not a directory`);
  }

  /* Create required dirs */
  const skillDirName = path.join(globalPath, name);
  if (
    (await fs.promises.exists(skillDirName)) &&
    (await fs.promises.lstat(skillDirName)).isDirectory()
  ) {
    throw new SkillAlreadyExistError(
      'The skill already exists try another name or ask the user if they want to overwrite',
    );
  } else {
    await fs.promises.mkdir(skillDirName);
    await fs.promises.writeFile(
      path.join(skillDirName, 'SKILL.md'),
      createSkillFileContent(name, description, content, disableModelInvocation),
    );
    return true;
  }
}

function createSkillFileContent(
  name: string,
  description: string,
  content: string,
  disableModelInvocation = false,
): string {
  // name/description are emitted as JSON double-quoted scalars, which are valid
  // YAML: a raw description containing ": " (e.g. "via GitHub: create ...")
  // would break the frontmatter and scanSkillDir would silently skip the skill.
  const skill = `---
name: ${JSON.stringify(name)}
description: ${JSON.stringify(description)}
disable-model-invocation: ${disableModelInvocation}
---

${content}`;

  return skill;
}
