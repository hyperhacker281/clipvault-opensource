'use strict';
// Prints the SHARE_PASSWORD_HASH value for a password read from stdin (never from the command line).
const crypto = require('node:crypto');
let pw = '';
process.stdin.on('data', d => { pw += d; });
process.stdin.on('end', () => {
  pw = pw.replace(/\r?\n$/, '').normalize('NFKC');
  const N = 32768, r = 8, p = 1, salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 32, { N, r, p, maxmem: 256 * 1024 * 1024 });
  // Dots, not dollar signs: the value goes through env files and compose interpolation.
  process.stdout.write(['scrypt', N, r, p, salt.toString('base64url'), hash.toString('base64url')].join('.') + '\n');
});
