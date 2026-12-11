const express = require('express');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const VERSION = process.env.APP_VERSION || '1.0.0';

const DATA_DIR = process.env.DATA_DIR || __dirname;
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const RESULTS_DIR = path.join(DATA_DIR, 'results');
const DB_PATH = path.join(DATA_DIR, 'jobs.db');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    startedAt TEXT,
    finishedAt TEXT,
    error TEXT,
    results TEXT NOT NULL,
    inputFile TEXT,
    originalName TEXT
  )
`);

const cols = db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name);
if (!cols.includes('originalName')) db.exec('ALTER TABLE jobs ADD COLUMN originalName TEXT');
if (!cols.includes('startedAt')) db.exec('ALTER TABLE jobs ADD COLUMN startedAt TEXT');
if (!cols.includes('finishedAt')) db.exec('ALTER TABLE jobs ADD COLUMN finishedAt TEXT');

const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 10 * 1024 * 1024, files: 10 }
});

app.use(express.static(path.join(__dirname, 'public')));

function formatJob(row) {
  let parsedError = null;
  if (row.error) {
    try {
      parsedError = JSON.parse(row.error);
    } catch {
      parsedError = { code: 'job_failed', message: row.error };
    }
  }

  let parsedResults = [];
  if (row.results) {
    try {
      parsedResults = JSON.parse(row.results);
    } catch {
      parsedResults = [];
    }
  }

  return {
    id: row.id,
    state: row.state,
    createdAt: row.createdAt,
    startedAt: row.startedAt || null,
    finishedAt: row.finishedAt || null,
    error: parsedError,
    results: parsedResults
  };
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', version: VERSION, topic: '46' });
});

app.get('/api/jobs', (req, res) => {
  const rows = db.prepare('SELECT * FROM jobs ORDER BY createdAt DESC LIMIT 100').all();
  res.json({ jobs: rows.map(formatJob) });
});

app.get('/api/jobs/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!row) {
    return res.status(404).json({ error: { code: 'not_found', message: 'Задание не найдено' } });
  }
  res.json(formatJob(row));
});

app.post('/api/jobs', upload.array('files', 10), (req, res) => {
  if (req.body && typeof req.body.params === 'string' && req.body.params.trim() !== '') {
    try {
      JSON.parse(req.body.params);
    } catch {
      return res.status(400).json({ error: { code: 'bad_params', message: 'Некорректный JSON в params' } });
    }
  }

  const uploadedFiles = req.files || [];
  if (uploadedFiles.length === 0) {
    return res.status(400).json({ error: { code: 'no_file', message: 'Файл не загружен' } });
  }

  const totalSize = uploadedFiles.reduce((sum, f) => sum + f.size, 0);
  if (totalSize > 50 * 1024 * 1024) {
    for (const f of uploadedFiles) {
      try { fs.unlinkSync(f.path); } catch {}
    }
    return res.status(413).json({ error: { code: 'total_size_exceeded', message: 'Суммарный размер больше 50 MiB' } });
  }

  const id = uuidv4();
  const firstFile = uploadedFiles[0];
  const createdAt = new Date().toISOString();

  db.prepare(
    'INSERT INTO jobs (id, state, createdAt, results, inputFile, originalName) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, 'queued', createdAt, '[]', firstFile.filename, firstFile.originalname || 'input.jsonl');

  console.log(`[${createdAt}] job=${id} event=accepted file=${firstFile.originalname || firstFile.filename}`);
  res.status(202).json({ id, state: 'queued' });
});

app.get('/api/jobs/:id/results/:name', (req, res) => {
  const safeName = path.basename(req.params.name);
  const filePath = path.join(RESULTS_DIR, req.params.id, safeName);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: { code: 'result_not_found', message: 'Файл результата не найден' } });
  }

  res.download(filePath, safeName);
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: { code: 'file_too_large', message: 'Файл больше 10 MiB' } });
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ error: { code: 'too_many_files', message: 'Максимум 10 файлов' } });
    }
    return res.status(400).json({ error: { code: 'upload_error', message: err.message } });
  }
  console.error('API error:', err);
  res.status(500).json({ error: { code: 'internal_error', message: 'Внутренняя ошибка сервера' } });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`API запущен на http://127.0.0.1:${PORT}`);
});
