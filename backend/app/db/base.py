"""SQLite persistence layer (SQLAlchemy 2.0).

One local database under <repo>/data holds everything the experimental studio learns.
Alembic is the single schema-evolution authority; `init_db()` upgrades through the migration
history, then `create_all()` only fills tables for a completely fresh local install.
"""

from __future__ import annotations

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.core.config import get_settings

_settings = get_settings()

# check_same_thread=False: FastAPI serves requests from a threadpool; SQLite is fine with
# short-lived sessions per request.
engine = create_engine(
    f"sqlite:///{_settings.db_path}",
    connect_args={"check_same_thread": False, "timeout": 30},
    future=True,
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False, future=True)


@event.listens_for(engine, "connect")
def _sqlite_pragmas(dbapi_connection, _connection_record):
    """Make local SQLite resilient under bounded catalog concurrency.

    WAL lets readers continue while the catalog writer commits batches; busy_timeout gives a
    short competing writer time to finish instead of immediately raising ``database is locked``.
    NORMAL synchronous keeps the local research DB durable without the severe FULL-mode write cost.
    """
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout=30000")
        cursor.execute("PRAGMA foreign_keys=ON")
    finally:
        cursor.close()


class Base(DeclarativeBase):
    pass


def init_db() -> None:
    from app.db import models  # noqa: F401  (register mappers)
    _run_migrations()
    Base.metadata.create_all(engine)


def _run_migrations() -> None:
    """Upgrade the local DB through Alembic. Falls back safely during source-only tooling where Alembic may be absent."""
    try:
        from alembic import command
        from alembic.config import Config
        cfg_path = _settings.repo_root / "alembic.ini"
        if not cfg_path.exists():
            return
        cfg = Config(str(cfg_path))
        cfg.set_main_option("script_location", str(_settings.repo_root / "migrations"))
        cfg.set_main_option("sqlalchemy.url", f"sqlite:///{_settings.db_path}")
        command.upgrade(cfg, "head")
    except Exception as exc:
        # create_all below still guarantees a usable local install; surface the migration issue in diagnostics.
        print(f"[db] alembic migration warning: {exc}")



def get_db():
    """FastAPI dependency: a request-scoped session that always closes."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
