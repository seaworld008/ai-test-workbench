// @ts-check
import fs from 'node:fs';
import path from 'node:path';

/** Refuse to replace or follow linked client settings (including junctions shared with another project).
 * @param {string} root @param {string} dest */
export function checkDestination(root, dest) {
  const relative = path.relative(root, dest);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Invalid setup destination');
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Linked setup path preserved: ' + current);
  }
}
