"""ORM models for the knowledge database.

Kept intentionally small but expressive: datasets and fields are stored per (id, region,
delay) so the same concept seen in different regions accumulates as separate rows the
similarity layer can link. JSON columns hold flexible payloads (selected ids, hypotheses)
without a table per shape.
"""

from __future__ import annotations

import time

from sqlalchemy import Boolean, Float, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _now() -> float:
    return time.time()


class Dataset(Base):
    __tablename__ = "datasets"
    __table_args__ = (UniqueConstraint("dataset_id", "region", "delay", name="uq_dataset_region_delay"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    dataset_id: Mapped[str] = mapped_column(String, index=True)
    region: Mapped[str] = mapped_column(String, index=True)
    delay: Mapped[int] = mapped_column(Integer, index=True)
    instrument: Mapped[str] = mapped_column(String, default="EQUITY")
    universe: Mapped[str] = mapped_column(String, default="")
    category: Mapped[str] = mapped_column(String, default="", index=True)
    name: Mapped[str] = mapped_column(String, default="")
    description: Mapped[str] = mapped_column(Text, default="")
    coverage: Mapped[float] = mapped_column(Float, default=0.0)
    value_score: Mapped[float] = mapped_column(Float, default=0.0)
    alpha_count: Mapped[int] = mapped_column(Integer, default=0)
    fetch_count: Mapped[int] = mapped_column(Integer, default=1)
    first_seen: Mapped[float] = mapped_column(Float, default=_now)
    last_seen: Mapped[float] = mapped_column(Float, default=_now)


class Field(Base):
    __tablename__ = "fields"
    __table_args__ = (UniqueConstraint("field_id", "region", "delay", name="uq_field_region_delay"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    field_id: Mapped[str] = mapped_column(String, index=True)
    dataset_id: Mapped[str] = mapped_column(String, index=True)
    region: Mapped[str] = mapped_column(String, index=True)
    delay: Mapped[int] = mapped_column(Integer, index=True)
    type: Mapped[str] = mapped_column(String, default="MATRIX")
    prefix: Mapped[str] = mapped_column(String, default="", index=True)
    description: Mapped[str] = mapped_column(Text, default="")
    alpha_count: Mapped[int] = mapped_column(Integer, default=0)
    is_virgin: Mapped[bool] = mapped_column(Boolean, default=False)
    first_seen: Mapped[float] = mapped_column(Float, default=_now)
    last_seen: Mapped[float] = mapped_column(Float, default=_now)


class Usage(Base):
    """Per-user usage counters (operators / fields / categories / datasets / regions), the
    substrate for the diversity engine. Populated as generation and simulation land."""
    __tablename__ = "usage"
    __table_args__ = (UniqueConstraint("kind", "key", "region", name="uq_usage"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kind: Mapped[str] = mapped_column(String, index=True)     # operator|field|category|dataset|region
    key: Mapped[str] = mapped_column(String, index=True)
    region: Mapped[str] = mapped_column(String, default="", index=True)
    count: Mapped[int] = mapped_column(Integer, default=0)
    sum_abs_fitness: Mapped[float] = mapped_column(Float, default=0.0)
    last_at: Mapped[float] = mapped_column(Float, default=_now)


class ResearchSession(Base):
    __tablename__ = "research_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_at: Mapped[float] = mapped_column(Float, default=_now, index=True)
    category: Mapped[str] = mapped_column(String, default="")
    region: Mapped[str] = mapped_column(String, default="")
    delay: Mapped[int] = mapped_column(Integer, default=1)
    goal: Mapped[str] = mapped_column(Text, default="")
    datasets_json: Mapped[str] = mapped_column(Text, default="[]")
    fields_json: Mapped[str] = mapped_column(Text, default="[]")
    provider: Mapped[str] = mapped_column(String, default="")
    model: Mapped[str] = mapped_column(String, default="")
    paper_name: Mapped[str] = mapped_column(String, default="")
    hypotheses_json: Mapped[str] = mapped_column(Text, default="[]")
    expressions_json: Mapped[str] = mapped_column(Text, default="[]")
    templates_json: Mapped[str] = mapped_column(Text, default="[]")


class SavedHypothesis(Base):
    """A reusable, deduplicated research thesis, independent of any one expression."""
    __tablename__ = "saved_hypotheses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String, unique=True, index=True)
    created_at: Mapped[float] = mapped_column(Float, default=_now, index=True)
    updated_at: Mapped[float] = mapped_column(Float, default=_now)
    title: Mapped[str] = mapped_column(Text, default="")
    payload_json: Mapped[str] = mapped_column(Text, default="{}")
    context_json: Mapped[str] = mapped_column(Text, default="{}")
    use_count: Mapped[int] = mapped_column(Integer, default=0)


class SimResult(Base):
    """A simulated alpha and its verdict against the success gate. `passed_gate` and
    `gate_reasons` capture exactly which metrics passed/failed, so the success-rate engine
    and reporting can reason over real, per-metric outcomes."""
    __tablename__ = "sim_results"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_at: Mapped[float] = mapped_column(Float, default=_now, index=True)
    alpha_id: Mapped[str] = mapped_column(String, default="", index=True)
    expression: Mapped[str] = mapped_column(Text, default="")
    region: Mapped[str] = mapped_column(String, default="", index=True)
    delay: Mapped[int] = mapped_column(Integer, default=1)
    universe: Mapped[str] = mapped_column(String, default="")
    neutralization: Mapped[str] = mapped_column(String, default="")
    sharpe: Mapped[float] = mapped_column(Float, nullable=True)
    fitness: Mapped[float] = mapped_column(Float, nullable=True)
    turnover: Mapped[float] = mapped_column(Float, nullable=True)
    returns: Mapped[float] = mapped_column(Float, nullable=True)
    margin: Mapped[float] = mapped_column(Float, nullable=True)
    drawdown: Mapped[float] = mapped_column(Float, nullable=True)
    self_corr: Mapped[float] = mapped_column(Float, nullable=True)
    prod_corr: Mapped[float] = mapped_column(Float, nullable=True)
    powerpool_corr: Mapped[float] = mapped_column(Float, nullable=True)
    tests_failed: Mapped[int] = mapped_column(Integer, default=0)
    passed_gate: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    gate_reasons: Mapped[str] = mapped_column(Text, default="[]")
    n_ops: Mapped[int] = mapped_column(Integer, default=0)
    tagged: Mapped[str] = mapped_column(String, default="")


class OperatorRef(Base):
    """The Operator Lab's single source of truth for how each operator is used correctly:
    signature, parameter kinds (positional vs keyword), a canonical example the LLM copies,
    and notes. Seeded from the account's operator definitions + curated examples; the user can
    edit any row (user_edited=True protects it from re-seeding)."""
    __tablename__ = "operator_ref"

    # Composite key: the same operator name (add, multiply, …) exists under REGULAR/SELECTION/COMBO.
    name: Mapped[str] = mapped_column(String, primary_key=True)
    scope: Mapped[str] = mapped_column(String, primary_key=True, default="REGULAR")   # REGULAR|SELECTION|COMBO
    signature: Mapped[str] = mapped_column(String, default="")
    params_json: Mapped[str] = mapped_column(Text, default="[]")   # [{name, kind, required, default}]
    example: Mapped[str] = mapped_column(Text, default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    user_edited: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[float] = mapped_column(Float, default=_now)


class Prompt(Base):
    __tablename__ = "prompts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_at: Mapped[float] = mapped_column(Float, default=_now, index=True)
    name: Mapped[str] = mapped_column(String, default="")
    scope: Mapped[str] = mapped_column(String, default="generate")   # generate|template
    category: Mapped[str] = mapped_column(String, default="")
    region: Mapped[str] = mapped_column(String, default="")
    body: Mapped[str] = mapped_column(Text, default="")
    datasets_json: Mapped[str] = mapped_column(Text, default="[]")
    source_research_id: Mapped[int] = mapped_column(Integer, default=0)
