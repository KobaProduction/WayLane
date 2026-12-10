# WayLane — локальный Backend + Frontend без основной панели

Это **самостоятельный тестовый стенд KobaProduction/WayLane**, а не подключение
к работающему Coolify, внешнему VPN Core или реальным Node. Используются
настоящие FastAPI Backend и React/Vite Frontend из этого монорепозитория,
SQLite с **синтетическими** данными и live Vite HMR. Не нужны Docker,
рабочая PostgreSQL или авторизация в основной панели WayLane.

## Быстрый запуск для агента

Из корня существующего checkout WayLane выполните:

```sh
python3 scripts/ui-review/agent-local.py up
python3 scripts/ui-review/agent-local.py check
python3 scripts/ui-review/agent-local.py credentials
```

**`up` — единственная команда, необходимая для старта.** Она проверяет исходники,
проверяет владение локальными процессами, при отсутствии зависимостей выполняет
`uv sync --frozen` для Backend и `bun install --frozen-lockfile` для Frontend,
создаёт отдельную локальную SQLite и запускает оба процесса. Ничего не
сбрасывает при повторном вызове. После запуска выводится актуальная строка
`Playwright MCP URL`; открывайте её в **Internal Playwright**, а не адрес
`127.0.0.1` внутри контейнера браузера.

**Логин для первого и последующих запусков:** `ui_review_owner`.
Пароль один раз генерируется при создании именно этой тестовой базы и не
меняется между запусками. Получить актуальную пару `{username, password}`
агент может командой `credentials` выше — она читает только локальный файл
`.runtime/agent-local/owner-credentials.json` с правами `0600`.
**Не копируйте пароль в Git, Issues, чат или DEV/PROD.** Общий жёстко заданный
пароль в репозитории не используется: стенд слушает частный сетевой интерфейс,
и опубликованный пароль был бы доступен другим процессам в этой сети.

### Адреса и изоляция

| Сервис | Привязка | Назначение |
| --- | --- | --- |
| Backend | `127.0.0.1:8321` | FastAPI, SQLite; не доступен извне контейнера Server |
| Frontend | `http://<частный IP Server>:5174` | React/Vite с HMR; адрес печатает `up` |
| API | `/api/` и `/sub/` через Vite | Только локальный Backend, без запросов к настоящей панели |
| Данные | `.runtime/agent-local/` | Локальные SQLite, JWT, закрытый файл учётных данных (`0600`), журналы и PID-файлы |

Этот частный IPv4 обнаруживается по локальному маршруту до Playwright;
**это не обещание доступности с физической LAN**. Запускатель не открывает
публичный интерфейс `0.0.0.0` и не устанавливает внешний туннель. Проверка
`check` подтверждает FastAPI 200, Vite 200, действительный HMR WebSocket
handshake (101), JSON-ответ API proxy и наличие актуальной схемы BlazeCore.

В тестовом UI можно создавать/редактировать Xray и BlazeCore документы через
настоящий API, использовать локальные авторизации и проверять ошибки.
Тестовые Node и события синтетические — реального VPN/Agent, сетевого
трафика, коммерческого биллинга и связей с production здесь **нет**.

### Управление после запуска

```sh
python3 scripts/ui-review/agent-local.py status
python3 scripts/ui-review/agent-local.py check
python3 scripts/ui-review/agent-local.py down
```

`status` показывает работающие локальные процессы и адрес браузера,
`check` выполняет однократную проверку, `down` останавливает только процессы,
запущенные этим скриптом, **сохраняя** SQLite и пароль для следующего `up`.
`setup` отдельно устанавливает отсутствующие зависимости из lockfiles, но
обычно не нужен: `up` выполняет подготовку самостоятельно. Пакеты Python 3.14,
Bun и uv должны быть доступны в окружении. Никаких фоновых автоматических
проверок/мониторинга стенд не создаёт; живым остаётся лишь запрошенный
Backend+Vite до выполнения `down`.

### Вход агента через Playwright

1. Запустить `up` и получить `Playwright MCP URL`.
2. Открыть URL через Internal Playwright MCP; если требуется вход, открыть
   страницу `/#/login`.
3. Выполнить `credentials` локально, использовать поля `username` и
   `password` при вводе в форму авторизации. Не публиковать реквизиты.
4. Проверить `/nodes/cores?engine=blazecore`, после правки UI — reload/HMR,
   затем `check`, screenshots desktop/mobile по задаче.

---

# Ручной режим для существующих UI-fixture (два терминала)

This is a browser-test fixture for the **real React/Vite frontend and FastAPI
Backend**, not a replacement for staging or a VPN/Core network acceptance test.
It never connects to a production database, Coolify or a real Node, and it
never starts the Agent, rootless Docker or a VPN Core. This keeps interface
iteration independent from CI/CD and the VPN infrastructure.

**Prerequisites:** existing locked Bun/node dependencies under
`services/frontend/node_modules`, Python/uv environment under
`services/backend/.venv`; the repo's supported toolchains. Two terminals
in the same authorised workspace:

1. From the repository root run `scripts/ui-review/start-backend.sh`.
   It verifies the **exact** private SQLite path inside ignored
   `.runtime/ui-review`, seeds an owner, two synthetic Node states and six
   example WSS events, and maintains a private, synthetic Fernet vault key in
   `.runtime/ui-review/vault.key` for local write-only credential tests.
   It then runs FastAPI on `127.0.0.1:8321` with its
   lifespan disabled (so no scheduler, workers or periodic jobs).
2. From the repository root run `scripts/ui-review/start-frontend.sh`.
   Vite serves the interface on port `5174` with hot reloading. Only when
   `WAYLANE_UI_REVIEW_API` exactly equals the local loopback Backend does Vite
   proxy `/api/` and `/sub/` to the fixture; never proxy live credentials or
   a production API through this dev server.
3. Open that Vite page using the already-authorised local Playwright browser
   session and log in with the **synthetic** credentials from
   `.runtime/ui-review/owner-credentials.json` (`0600`, ignored by Git).
   Never print or commit those credentials. Exercise `/nodes`, its
   **Add node** dialog, `/nodes/logs`, direct navigation and mobile viewport.
4. Stop each foreground server when finished. Keep the ignored test database
   only if follow-up UI work needs the same scenario. Neither command deletes
   or resets any existing database, credentials or live server resource.

## Core Editor browser acceptance (required for Core Editor UI changes)

Use the same isolated FastAPI + Vite fixture **before publishing** Core Editor UI
changes; a TypeScript build or component unit test is not an interactive
browser acceptance. With the synthetic owner in Chromium, open
`/#/nodes/cores`, create an Xray core and REALITY preset, and exercise:

- Manual REALITY inbound: generate X25519/Short ID, supply server name and
  target, save the inbound and the core, then reopen it.
- Switch the saved inbound to the managed preset, verify the persisted
  `waylanePresetId` and absence of inline `privateKey`, then reopen the form.
  Its selected preset must be shown without a second selection.
- Return to manual with a **new synthetic** key and confirmation; the
  authenticated Backend must remove the binding only after validation.
  An assigned Node/core pair must reject preset changes rather than
  silently rotate working VPN credentials.
- Open the preset-management link in a fresh tab. It must navigate to the
  hash-based `/nodes/presets?kind=reality` route and show the REALITY preset catalog.
  Check the selector and modal at narrow mobile and desktop viewport widths.

Keep the tested database, screenshot and browser state synthetic, and never
interpret this fixture as a real Node, REALITY handshake or WAN routing test.

**Acceptance scope:** Node creation and invitations are real API operations
only in the isolated SQLite fixture; the local Node entries and WSS events
are synthetic. No real tunnelling, Agent update, registry pull or Core
connectivity is asserted. Such acceptance remains a separate runtime gate.
