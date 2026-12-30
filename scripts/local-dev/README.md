# WayLane — самостоятельная локальная среда разработки

Это **полноценный локальный контур WayLane** для разработки и проверки Frontend,
Backend API, бизнес-логики, авторизации, конфигураций, подписок, пресетов и
сохранения состояния. Это не урезанный mock-сервис.
Запускаются настоящие FastAPI (`ROLE=all-in-one`, `TESTING=false`, **lifespan on**)
и React/Vite (**HMR**). Данные хранятся в отдельной TimescaleDB, не в DEV/PROD.

## Переносимая TimescaleDB

Нужны Python 3 и Docker с Compose v2. Команда `up` менеджера запускает базу автоматически.
Для отдельного запуска из корня проекта в Windows и Linux используйте

```sh
python scripts/local-dev/timescaledb.py start
python scripts/local-dev/timescaledb.py status
python scripts/local-dev/timescaledb.py stop
```

Для каждого рабочего каталога используется отдельный проект Compose. Docker
назначает два свободных порта на `127.0.0.1`. Приложение использует PgBouncer
в режиме транзакций (внутренний порт 6432). Первичная настройка и миграции
подключаются к TimescaleDB напрямую (5432). Команда `status` скрипта
`timescaledb.py` показывает фактические порты. Уже созданный контейнер
используется только при совпадении рабочего каталога Compose.
При первом запуске создаются каталог
`.runtime/local-dev/timescaledb/data` и соседний файл `password`. Скрипт запуска
Backend сам получает строку подключения. Не добавляйте содержимое `.runtime` в Git.
Для переноса остановите Backend и базу, скопируйте весь каталог `.runtime/local-dev`
вместе с ключами и правами доступа. Для переноса файлов кластера нужны та же
архитектура и версия образа. При смене платформы используйте логический дамп и
процедуру восстановления TimescaleDB. Не копируйте файлы работающей базы.

Для проверки миграций запустите из корня проекта интерпретатором окружения Backend

```sh
python scripts/local-dev/timescaledb.py test -q tests/test_timescale_history.py
```

Каждый запуск поднимает отдельный тестовый сервер с временным хранилищем и случайным портом.

## Запуск

Из корня репозитория `KobaProduction/WayLane` (путь в Server workspace;
на другой машине укажите путь своего checkout):

```sh
cd /workspace/projects/waylane/repository
python3 scripts/local-dev/manage.py up
python3 scripts/local-dev/manage.py check
python3 scripts/local-dev/manage.py credentials
```

`up` проверяет наличие исходников, Bun **1.4.4** (версия WayLane CI) и lock-файлов, при необходимости устанавливает
зависимости через `uv sync --frozen` и `bun install --frozen-lockfile`, поднимает
FastAPI на `127.0.0.1:8321` и Vite на приватном IP рабочего окружения (порт
`5174`). Дополнительная основная панель, Docker, Coolify и VPN-Node не нужны.
После старта выводится **Playwright MCP URL**. Откройте его через Internal
Playwright. Это адрес частной сети Server workspace, а не гарантированно
доступный адрес физической LAN.

### Параллельные Git worktree

По умолчанию локальная среда использует Backend `127.0.0.1:8321` и Frontend
`<приватный IP>:5174`. Если эти порты заняты **другим** checkout, не
останавливайте его процессы. Укажите два свободных непривилегированных порта
при каждом обращении к запускателю нужного worktree:

```sh
export WAYLANE_LOCAL_DEV_BACKEND_PORT=8431
export WAYLANE_LOCAL_DEV_FRONTEND_PORT=5281
python3 scripts/local-dev/manage.py up
python3 scripts/local-dev/manage.py check
python3 scripts/local-dev/manage.py status
# По окончании проверки — остановить только собственные процессы:
python3 scripts/local-dev/manage.py down
```

Порты должны быть каноническими десятичными числами `1024..65535`, разными
для Backend и Frontend. API-прокси Vite разрешает **только** явно выбранный
`http://127.0.0.1:<порт>`; сторонние, DEV/PROD и wildcard targets
отклоняются. Данные, ключи и PID хранятся отдельно в игнорируемом Git
`.runtime/local-dev` именно этого worktree. Запускатель не перехватывает
чужие порты или чужие PID.

**Логин:** `waylane_local_admin`. **Пароль:** вывод команды `credentials`.
Пароль генерируется единожды при первой инициализации, хранится в
`.runtime/local-dev/timescaledb/owner-credentials.json` с правами `0600` и не меняется
при `up`/`down`. Пустая база получает собственный файл. При первом запуске
существующей TimescaleDB прежний файл копируется только после проверки
пароля локального владельца по записи в этой базе. Агенты могут считывать его командой, но не должны
публиковать пароль в Git, логи, Issues или чат. Общее статическое значение
пароля в репозитории не используется.

## Что работает

- Реальный FastAPI с обычным lifespan: инициализация прикладных сервисов,
  локальный scheduler, обработчики API, валидация, права доступа и транзакции.
- Локальная TimescaleDB с полной доступной ORM-схемой, тестовым владельцем,
  демонстрационными Node и событиями. Все записи через API остаются в БД
  между перезапусками. `TESTING=false` — это обычный прикладной режим.
- React/Vite с живым HMR. `/api/` и `/sub/` проксируются **только** на
  `127.0.0.1:8321` через тот же браузерный origin.
- OpenAPI/Swagger: `http://127.0.0.1:8321/openapi.json` и `/docs` внутри
  Server workspace. Для браузера используйте локальный адрес Vite.
- Проверка API, сценариев Backend и бизнес-правил возможна через реальные
  HTTP-запросы, браузер и адресные Python-тесты; это не только визуальное
  тестирование редактора.

Отдельные Agent/Node, фактические VPN Core, TUN/UDP,
сетевой data plane, внешние провайдеры, реальные уведомления и production
биллинг здесь **не запускаются**. Для этих сценариев необходим отдельный
интеграционный стенд; локальный запуск не доказывает их работоспособность.
`NATS_ENABLED=false`, удалённые секреты не наследуются, OTLP отключён.
Локальный запуск использует Bun 1.4.4 из PATH или проверенный бинарник
`.runtime/local-dev/toolchains/bun`. Bun 1.4.0 в этом окружении зависает при
загрузке vendor-модулей и потому отклоняется. Запускатель не изменяет
глобальный Bun и не скачивает исполняемый файл без явной установки.
Scheduler работает только в локальном Backend на отдельной TimescaleDB; состояние
Node-worker в панели может быть недоступно без реального Agent/Node.

## Проверка и управление

```sh
cd /workspace/projects/waylane/repository
python3 scripts/local-dev/manage.py status
python3 scripts/local-dev/manage.py check
python3 -m unittest discover -s scripts/local-dev -p test_local_dev.py
python3 scripts/local-dev/manage.py down
```

`check` проверяет HTTP Backend, OpenAPI, защиту API, Vite, WebSocket HMR
(HTTP `101`), API-прокси и локальную БД. После любой правки Backend API
можно перезапустить только локальный процесс через `down/up`; frontend
перекомпилируется по HMR без пересборки. `down` останавливает только
процессы текущего локального окружения и сохраняет БД, ключи и пароли.
Повторный `up` безопасен, если процессы уже запущены.

При необходимости полный набор Backend-тестов запускается из
`services/backend/` через штатный `uv run --no-project --python 3.14 python -m pytest`;
Frontend — через `services/frontend/scripts/verify.sh` или отдельные Bun-тесты.
Используйте обычные проверки соответствующего сервиса, не подменяя их
наличием открытой панели.

Файлы состояния (игнорируются Git): `.runtime/local-dev/timescaledb/`,
`timescaledb/owner-credentials.json`, `vault.key`, `logs/`, `*.pid.json`. Запускатель
защищает от подмены путей и PID, не перезаписывает существующие реквизиты,
не останавливает чужие процессы. Сервис слушает loopback/backend и
приватный сетевой интерфейс/frontend: **не публикуйте этот стенд в Интернет**.

Предыдущий локальный стенд в рабочем Server workspace перенесён с сохранением
данных и пароля. Устаревшие локальные данные других сценариев не меняются и не используются
этим запускателем.
