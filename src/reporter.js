import fs from 'node:fs';
import path from 'node:path';

export class ProgressReporter {
  constructor({ projectDir, log }) {
    this.file = path.join(projectDir, 'progress.json');
    this.log = log;
  }

  update(data) {
    const temporary = this.file + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n');
      fs.renameSync(temporary, this.file);
    } catch (error) {
      this.log('无法更新进度文件: ' + error.code);
    }
  }
}
