import json
import logging

from alembic.command import upgrade
from alembic.config import Config
from fastapi.testclient import TestClient
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import create_engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.db import base


class TestSettings(BaseSettings):
    test_from: str = "local"
    database_url: str

    model_config = SettingsConfigDict(env_file=".env", case_sensitive=False, extra="ignore")


test_settings = TestSettings()

XRAY_JSON_TEST_FILE = "tests/api/xray_config-test.json"

TEST_FROM = test_settings.test_from
DATABASE_URL = test_settings.database_url
engine = create_async_engine(DATABASE_URL, poolclass=NullPool)
TestSession = async_sessionmaker(autocommit=False, autoflush=False, expire_on_commit=False, bind=engine)


def run_migrations_sync():
    """Run Alembic migrations synchronously."""
    try:
        sync_db_url = DATABASE_URL.replace("postgresql+asyncpg", "postgresql+psycopg")
        alembic_cfg = Config("alembic.ini")
        alembic_cfg.set_main_option("sqlalchemy.url", sync_db_url)

        # Alembic's fileConfig disables pre-existing application loggers. Keep
        # migration setup from making later log assertions depend on test order.
        logger_states = {
            logger: logger.disabled
            for logger in logging.root.manager.loggerDict.values()
            if isinstance(logger, logging.Logger)
        }
        try:
            with create_engine(sync_db_url).connect() as connection:
                alembic_cfg.attributes["connection"] = connection
                upgrade(alembic_cfg, "head")
        finally:
            for logger, disabled in logger_states.items():
                logger.disabled = disabled
        print("[migrations] Migrations completed successfully")
        return True  # Migrations ran successfully
    except Exception as e:
        print(f"[migrations] Error running migrations: {e}", file=__import__("sys").stderr)
        raise


if TEST_FROM == "local":
    run_migrations_sync()


class GetTestDB:
    def __init__(self):
        self.db = TestSession()

    async def __aenter__(self):
        return self.db

    async def __aexit__(self, exc_type, exc_value, traceback):
        if isinstance(exc_value, SQLAlchemyError):
            await self.db.rollback()  # rollback on exception

        await self.db.close()


async def get_test_db():
    async with GetTestDB() as db:
        yield db


from app import create_app  # noqa


app = create_app()


app.dependency_overrides[base.get_db] = get_test_db


with open(XRAY_JSON_TEST_FILE, "w") as f:
    f.write(
        json.dumps(
            {
                "log": {"loglevel": "warning"},
                "routing": {"rules": [{"ip": ["geoip:private"], "outboundTag": "BLOCK", "type": "field"}]},
                "inbounds": [
                    {
                        "tag": "Shadowsocks TCP",
                        "listen": "0.0.0.0",
                        "port": 1080,
                        "protocol": "shadowsocks",
                        "settings": {"clients": [], "network": "tcp,udp"},
                    }
                ],
                "outbounds": [{"protocol": "freedom", "tag": "DIRECT"}, {"protocol": "blackhole", "tag": "BLOCK"}],
            },
            indent=4,
        )
    )


client = TestClient(app)
