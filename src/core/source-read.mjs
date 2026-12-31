// @ts-check
import fs from 'node:fs';

/** Read no more than the approved byte count and one sentinel byte. A short
 * read or a growing input invalidates the scan instead of producing a prefix.
 * @param {string} file @param {number} bytes */
export function readSizedSource(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(bytes + 1);
    let offset = 0, n;
    while (offset < buf.length && (n = fs.readSync(fd, buf, offset, buf.length - offset, null))) offset += n;
    if (offset !== bytes) throw new Error('Source changed');
    return buf.toString('utf8', 0, offset);
  } finally { fs.closeSync(fd); }
}
