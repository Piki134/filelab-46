# Курсовая работа: Сервис обработки файлов на Linux (Тема 46)

## 1. Устройство системы
Система разделена на независимые компоненты:
* **Nginx**: принимает HTTP-запросы на порт 80, отдает статику (`public/index.html`) и проксирует `/api/` на `127.0.0.1:3000`.
* **Node.js API (server.js)**: принимает файлы (Multer), создает задание в SQLite (статус `queued`), отдает результаты.
* **SQLite (jobs.db)**: хранит метаданные и статусы (`queued`, `running`, `succeeded`, `failed`).
* **Worker (worker.js)**: фоновый процесс, берет задачи из БД, запускает изолированный дочерний процесс `processor.js` (с таймаутом 120 сек) и обновляет статус.
* **Processor (processor.js)**: реализует конечный автомат проверки операций `open`, `write`, `close` и генерирует `protocol-report.json`.
Пути: код в `/home/dmitriy/filelab`, службы в `/etc/systemd/system/filelab-*.service`.

## 2. Развёртывание с чистой ОС
1. Установка зависимостей: `sudo apt install nodejs npm nginx sqlite3 -y`
2. Установка библиотек: `cd ~/filelab && npm install`
3. Настройка Nginx: файл `/etc/nginx/sites-available/default` (настройка `client_max_body_size 64M` и проксирование на `127.0.0.1:3000`).
4. Создание служб `filelab-api` и `filelab-worker` в `/etc/systemd/system/`.
5. Запуск: `sudo systemctl enable --now filelab-api filelab-worker nginx`.

## 3. Эксплуатация и диагностика
* Проверка работы: `curl http://127.0.0.1/api/health`
* Статус служб: `sudo systemctl status filelab-api filelab-worker`
* Логи выполнения: `sudo journalctl -u filelab-worker -n 50 --no-pager`
* Аварийное восстановление: если воркер упал, при следующем запуске он переводит зависшие задачи из `running` в `failed` (interrupted).
* Перезапуск: `sudo systemctl restart filelab-api filelab-worker`

## 4. Выполненные испытания
1. **Успешная обработка (Файл test46.jsonl)**: Задание ID 6237071c. Результат: 4 принятых события, 2 нарушения, 1 незакрытый файл (H). Скачан файл `protocol-report.json`.
2. **Сбой воркера**: При остановке `filelab-worker` задание остается в статусе `queued`. После перезапуска службы задание успешно обрабатывается.
3. **Неверный формат**: При загрузке файла с ошибками JSON задание переходит в статус `succeeded` с пустым списком событий и списком нарушений в отчете (сервер не падает).
4. **Перезагрузка**: При `sudo reboot` все службы поднимаются автоматически, очередь и результаты сохраняются.
