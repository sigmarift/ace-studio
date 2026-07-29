"""SQLite persistence layer (SQLAlchemy 2.0).

One local database under <repo>/data holds everything the "intelligent" studio learns:
datasets and fields across every region, their cross-region similarity, per-user usage,
saved research sessions and prompts, and provenance. `init_db()` creates the schema on
first run; there is no separate migration step for the local single-file DB.
"""

from __future__ import annotations

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.core.config import get_settings

_settings = get_settings()

# check_same_thread=False: FastAPI serves requests from a threadpool; SQLite is fine with
# short-lived sessions per request.
engine = create_engine(
    f"sqlite:///{_settings.db_path}",
    connect_args={"check_same_thread": False},
    future=True,
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False, future=True)


class Base(DeclarativeBase):
    pass


def init_db() -> None:
    from app.db import models  # noqa: F401  (register mappers)
    Base.metadata.create_all(engine)


def get_db():
    """FastAPI dependency: a request-scoped session that always closes."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
