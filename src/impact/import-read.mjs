// @ts-check
import fs from 'node:fs';
import { readSizedSource } from '../core/source-read.mjs';

const MAX_GRAPH_FILE_BYTES = 512 * 1024;

/** @typedef {{file:string,reason:string,sizeBytes:number|null,limitBytes:number|null}} ImportIssue */

/** @param {string} full @param {string} file @param {ImportIssue[]} issues */
export function readImportSource(full, file, issues) {
  const limitBytes = MAX_GRAPH_FILE_BYTES;
  let sizeBytes = null;
  try {
    const stat = fs.lstatSync(full);
    if (!stat.isFile()) throw new Error('Not a regular file');
    sizeBytes = stat.size;
    if (sizeBytes > limitBytes) {
      issues.push({ file, reason:'FILE_TOO_LARGE', sizeBytes, limitBytes });
      return null;
    }
    return readSizedSource(full, sizeBytes);
  } catch {
    issues.push({ file, reason:'READ_FAILED', sizeBytes, limitBytes });
    return null;
  }
}
