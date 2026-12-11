const Database = require('better-sqlite3');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_CONCURRENT = Math.max(1, parseInt(process.env.MAX_CONCURRENT || '1', 10) || 1);
const DATA_DIR = process.env.DATA_DIR || __dirname;
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const RESULTS_DIR = path.join(DATA_DIR, 'results');
const DB_PATH = path.join(DATA_DIR, 'jobs.db');

const db = new Database(DB_PATH);
let activeCount = 0;

function failJob(jobId, code, message) {
  const errObj = JSON.stringify({ code, message });
  const finishedAt = new Date().toISOString();
  db.prepare("UPDATE jobs SET state = 'failed', finishedAt = ?, error = ? WHERE id = ?")
    .run(finishedAt, errObj, jobId);
  console.log(`[${finishedAt}] job=${jobId} event=failed code=${code} reason=${message}`);
}

const interrupted = db.prepare(
  "UPDATE jobs SET state = 'failed', finishedAt = ?, error = ? WHERE state = 'running'"
).run(new Date().toISOString(), JSON.stringify({ code: 'interrupted', message: 'Прервано при перезапуске обработчика' }));

if (interrupted.changes > 0) {
  console.log(`Помечено как interrupted задач: ${interrupted.changes}`);
}

console.log(`Worker запущен (лимит одновременных задач: ${MAX_CONCURRENT})`);

setInterval(() => {
  while (activeCount < MAX_CONCURRENT) {
    const job = db.prepare("SELECT * FROM jobs WHERE state = 'queued' ORDER BY createdAt ASC, rowid ASC LIMIT 1").get();
    if (!job) break;

    const startedAt = new Date().toISOString();
    const claimed = db.prepare(
      "UPDATE jobs SET state = 'running', startedAt = ? WHERE id = ? AND state = 'queued'"
    ).run(startedAt, job.id);

    if (claimed.changes === 0) continue;

    activeCount++;

    if (!job.inputFile) {
      failJob(job.id, 'missing_input', 'Входной файл не найден');
      activeCount--;
      continue;
    }

    const inputPath = path.join(UPLOADS_DIR, job.inputFile);
    const jobResultDir = path.join(RESULTS_DIR, job.id);
    fs.mkdirSync(jobResultDir, { recursive: true });

    const tempReportPath = path.join(jobResultDir, 'protocol-report.json.tmp');
    const finalReportPath = path.join(jobResultDir, 'protocol-report.json');

    const child = execFile(
      process.execPath,
      [path.join(__dirname, 'processor.js'), inputPath],
      { timeout: 120000 },
      (error, stdout, stderr) => {
        activeCount--;

        try { fs.unlinkSync(inputPath); } catch {}

        if (error) {
          const code = error.killed ? 'timeout' : 'process_error';
          const reason = stderr && stderr.trim() ? stderr.trim() : error.message;
          try { fs.unlinkSync(tempReportPath); } catch {}
          failJob(job.id, code, reason);
          return;
        }

        try {
          const parsed = JSON.parse(stdout);
          if (parsed.error) {
            try { fs.unlinkSync(tempReportPath); } catch {}
            failJob(job.id, 'invalid_input', parsed.error);
            return;
          }

          fs.writeFileSync(tempReportPath, JSON.stringify(parsed.report, null, 2), 'utf8');
          fs.renameSync(tempReportPath, finalReportPath);

          const stat = fs.statSync(finalReportPath);
          const finishedAt = new Date().toISOString();
          const jobResults = [
            {
              name: 'protocol-report.json',
              size: stat.size,
              url: `/api/jobs/${job.id}/results/protocol-report.json`,
              summary: parsed.summary
            }
          ];

          db.prepare("UPDATE jobs SET state = 'succeeded', finishedAt = ?, error = NULL, results = ? WHERE id = ?")
            .run(finishedAt, JSON.stringify(jobResults), job.id);

          console.log(`[${finishedAt}] job=${job.id} pid=${child.pid} event=succeeded`);
        } catch (parseErr) {
          try { fs.unlinkSync(tempReportPath); } catch {}
          failJob(job.id, 'bad_output', 'Не удалось разобрать ответ обработчика');
        }
      }
    );

    console.log(`[${startedAt}] job=${job.id} pid=${child.pid} event=started`);
  }
}, 1000);
