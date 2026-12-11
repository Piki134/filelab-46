const fs = require('fs');

function processFile(filePath) {
  let violations = 0;
  let accepted = 0;
  const states = {};
  const history = {};
  const allowedEvents = [];
  const violationList = [];

  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) {
      return { error: 'Файл пустой' };
    }

    const buffer = fs.readFileSync(filePath);
    const text = buffer.toString('utf8');
    if (text.includes('\uFFFD')) {
      return { error: 'Некорректная кодировка UTF-8' };
    }

    const rawLines = text.split(/\r?\n/);
    const nonEmptyLines = rawLines
      .map((line, idx) => ({ line, lineNumber: idx + 1 }))
      .filter((item) => item.line.trim() !== '');

    if (nonEmptyLines.length === 0) {
      return { error: 'Файл не содержит записей' };
    }

    for (const { line, lineNumber } of nonEmptyLines) {
      let data;
      try {
        data = JSON.parse(line);
      } catch {
        violations++;
        violationList.push({ line: lineNumber, reason: 'Некорректный JSON' });
        continue;
      }

      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        violations++;
        violationList.push({ line: lineNumber, reason: 'Ожидался JSON-объект' });
        continue;
      }

      const file = data.file;
      const op = data.op;

      if (typeof file !== 'string' || file.trim() === '' || typeof op !== 'string') {
        violations++;
        violationList.push({ line: lineNumber, file, op, reason: 'Неверные поля file или op' });
        continue;
      }

      if (!Object.prototype.hasOwnProperty.call(states, file)) {
        states[file] = 'closed';
        history[file] = [{ state: 'closed', action: 'init', line: 0 }];
      }

      const currentState = states[file];
      let valid = false;
      let reason = '';

      if (op === 'open') {
        if (currentState === 'closed') {
          states[file] = 'open';
          valid = true;
        } else {
          reason = 'Повторный open для уже открытого файла';
        }
      } else if (op === 'write') {
        if (currentState === 'open') {
          valid = true;
        } else {
          reason = 'Запись в закрытый файл';
        }
      } else if (op === 'close') {
        if (currentState === 'open') {
          states[file] = 'closed';
          valid = true;
        } else {
          reason = 'Закрытие уже закрытого файла';
        }
      } else {
        reason = 'Недопустимая операция';
      }

      if (valid) {
        accepted++;
        allowedEvents.push({ line: lineNumber, file, op });
        history[file].push({ state: states[file], action: op, line: lineNumber });
      } else {
        violations++;
        violationList.push({ line: lineNumber, file, op, reason });
      }
    }
  } catch (err) {
    return { error: err.message || 'Ошибка чтения файла' };
  }

  const unclosed = Object.keys(states).filter((f) => states[f] === 'open');

  return {
    summary: { accepted, violations, unclosed },
    report: {
      allowedEvents,
      violationList,
      finalStates: states,
      unclosed,
      history
    }
  };
}

const targetFile = process.argv[2];
if (targetFile) {
  console.log(JSON.stringify(processFile(targetFile)));
}
