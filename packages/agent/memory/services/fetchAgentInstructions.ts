import fs from 'fs';
import path from 'path';
import os from 'os';
import { Role, type SystemMessage } from '@baby-panda/types';

export interface AgentInstructionDirs {
  cwd: string;
  home: string;
}

function defaultDirs(): AgentInstructionDirs {
  return { cwd: process.cwd(), home: os.homedir() };
}

async function searchInstructionFiles(dirs: AgentInstructionDirs) {
  const files: string[] = [];
  const stopAt = getSearchStopPath(dirs.cwd, dirs.home);

  let currentPath = path.resolve(dirs.cwd);
  while (true) {
    const file = await getAgentInstructionFilePath(currentPath);
    if (file !== null) {
      files.push(file);
    }
    if (currentPath === stopAt) {
      break;
    }
    const parent = path.dirname(currentPath);
    if (parent === currentPath) {
      break;
    }
    currentPath = parent;
  }

  const rootAgentFilePath = path.join(dirs.home, '.babypanda', 'BABYPANDA.md');
  if (await fs.promises.exists(rootAgentFilePath)) {
    files.push(rootAgentFilePath);
  }
  return files.reverse();
}

/**
 * Stops the upward search at the home directory when the working directory is
 * below it. A working directory outside home is searched up to the filesystem
 * root instead.
 */
function getSearchStopPath(cwd: string, home: string): string {
  const relative = path.relative(path.resolve(home), path.resolve(cwd));
  if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
    return path.resolve(home);
  }
  return path.parse(path.resolve(cwd)).root;
}

/**
 * Finds the instruction file for one directory. BABYPANDA.md is the native
 * name and takes precedence; AGENTS.md is only used when BABYPANDA.md is not
 * present in that same directory.
 */
async function getAgentInstructionFilePath(currentLocation: string): Promise<string | null> {
  const instructionFilesPossibleNames = ['BABYPANDA.md', 'AGENTS.md'];
  for (const name of instructionFilesPossibleNames) {
    const filePath = path.join(currentLocation, name);
    if (await fs.promises.exists(filePath)) {
      return filePath;
    }
  }
  return null;
}

export async function getAgentInstructions(
  dirs: Partial<AgentInstructionDirs> = {},
): Promise<SystemMessage[]> {
  const resolvedDirs = { ...defaultDirs(), ...dirs };
  const filePaths = await searchInstructionFiles(resolvedDirs);
  const contents: SystemMessage[] = [];
  for (const file of filePaths) {
    const content = await readAgentFile(file);
    contents.push({ role: Role.system, content });
  }
  return contents;
}

async function readAgentFile(filePath: string): Promise<string> {
  const MAX_BYTES = 64 * 1024; // 65,536 bytes
  //open file

  const fileHandler = await fs.promises.open(filePath, 'r');

  try {
    // allocating buffer
    const buffer = Buffer.alloc(MAX_BYTES);

    // read up to MAX_BYTES of a file
    const { bytesRead } = await fileHandler.read(buffer, 0, MAX_BYTES, 0);
    let text = buffer.toString('utf-8', 0, bytesRead);

    if (bytesRead === MAX_BYTES && text.endsWith('')) {
      text = text.replace(/\ufffd+$/, '');
    }
    return text;
  } finally {
    await fileHandler.close();
  }
}
