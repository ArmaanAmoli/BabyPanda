import { projectDir } from '../constants';
import { read, edit, write, list } from '../../tools/filesystem';
import fs from 'fs';
import path from 'path';

export async function listNotes() {
  const notes = await list(projectDir);
  const result: string[] = [];
  for (const note of notes) {
    result.push(note.replaceAll('.md', ''));
  }
  return result;
}

export async function readNotes(fileName: string, offset?: number, limit?: number) {
  const notesPath = path.join(projectDir, fileName + '.md');
  const content = await read({ path: notesPath, offset: offset, limit: limit });
  return content;
}

export async function writeNotes(fileName: string, content: string) {
  const notesPath = path.join(projectDir, fileName + '.md');
  await write(notesPath, content);
  return true;
}

export async function editNotes(fileName: string, old_str: string, new_str: string) {
  const notesPath = path.join(projectDir, fileName + '.md');
  await edit({ path: notesPath, old_str, new_str });
  return true;
}

/**
 * Deletes a notes file. The name is confined to the project notes directory:
 * anything that resolves outside it (a traversal segment, an absolute path)
 * is rejected before the file is touched. `MEMORY.md` lives in the same
 * directory but is durable memory, not a note, so it is never deletable here.
 */
export async function deleteNotes(fileName: string) {
  if (fileName === 'MEMORY') {
    throw new Error('MEMORY.md is project memory, not a note; it cannot be deleted.');
  }
  const notesPath = path.resolve(path.join(projectDir, fileName + '.md'));
  if (path.dirname(notesPath) !== path.resolve(projectDir)) {
    throw new Error(`Invalid notes file name: ${fileName}`);
  }
  try {
    await fs.promises.unlink(notesPath);
  } catch (err) {
    throw new Error(`Could not delete note ${fileName}.md: ${(err as Error).message}`, {
      cause: err,
    });
  }
  return true;
}
