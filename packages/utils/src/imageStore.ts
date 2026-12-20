import fs from 'fs';
import path from 'path';
import os from 'os';
import { createHash } from 'crypto';

const LOCAL_FOLDER = '.local';
const BLOB_FOLDER = 'blob-store';
const BLOB_STORE_PATH = path.join(os.homedir(), '.babypanda', LOCAL_FOLDER, BLOB_FOLDER);

export namespace BlobStore {
  export async function store(blob: Buffer) {
    const hash = createHash('sha256').update(blob).digest('hex');
    const filePath = path.join(BLOB_STORE_PATH, hash);
    await fs.promises.mkdir(BLOB_STORE_PATH, { recursive: true });
    await fs.promises.rm(filePath, { force: true });
    await fs.promises.writeFile(filePath, blob, { mode: 0o400 });
    return hash;
  }
  export async function get(hash: string) {
    const buffer = await fs.promises.readFile(path.join(BLOB_STORE_PATH, hash));
    return buffer;
  }
  export async function blobToDataUrl(hash: string) {
    const buffer = await get(hash);
    // Product decision: fall back to PNG when the stored MIME is unknown.
    return `data:image/png;base64,${buffer.toString('base64')}`;
  }
  export function dataUrlToBlob(dataUrl: string) {
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const blob = Buffer.from(base64, 'base64');
    return blob;
  }
}
