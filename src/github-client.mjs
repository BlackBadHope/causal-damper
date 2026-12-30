import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function createGhClient({ execFileFn = execFileAsync, maxBuffer = 20 * 1024 * 1024 } = {}) {
  return {
    async requestJson(endpoint) {
      const { stdout } = await execFileFn('gh', ['api', endpoint], { maxBuffer });
      return { data: JSON.parse(stdout), headers: {}, status: 200 };
    },
  };
}
