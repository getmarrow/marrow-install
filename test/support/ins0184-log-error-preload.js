// Test-only preload (installer 0.1.84 F-a rows): makes the install-log write fail with the errno code named in
// INS0184_LOG_ERROR (for example ENOSPC, a full disk). The error message carries INS0184_LOG_MARKER and a fake path,
// so a test can prove the installer prints the code only, never the message text.
const fs = require('node:fs');

const code = process.env.INS0184_LOG_ERROR;
const marker = process.env.INS0184_LOG_MARKER || '';
if (code) {
  const original = fs.writeFileSync;
  fs.writeFileSync = function writeFileSync(file, ...rest) {
    if (typeof file === 'string' && /[\\/]\.marrow[\\/]logs[\\/]install-[^\\/]+\.log$/.test(file)) {
      const error = new Error(`${code}: stub failure ${marker} at /var/fixture/other/path`);
      error.code = code === 'NOCODE' ? undefined : code;
      error.path = '/var/fixture/other/path';
      throw error;
    }
    return original.call(this, file, ...rest);
  };
}
