from app.main import app  # noqa: F401 - initializes the vendored module path

import session_manager as sm
from app.brain import engine


class _AuthResponse:
    status_code = 201


class _AuthSession:
    def __init__(self):
        self.timeout = None

    def post(self, _url, *, timeout):
        self.timeout = timeout
        return _AuthResponse()


def test_ui_probe_is_single_bounded_request(monkeypatch):
    seen = {}

    def fake_probe(session, *, retries=None, timeout=None):
        seen.update(session=session, retries=retries, timeout=timeout)
        return sm.UNKNOWN, 0

    monkeypatch.setattr(sm, "_probe", fake_probe)
    monkeypatch.setattr(sm.time, "time", lambda: 1000.0)
    sm._state.clear()

    assert sm._cached_probe("saved-session") == (sm.UNKNOWN, 0)
    assert seen == {
        "session": "saved-session",
        "retries": 1,
        "timeout": sm.UI_PROBE_TIMEOUT,
    }


def test_unknown_session_never_authorizes_workspace(monkeypatch):
    monkeypatch.setattr(sm, "_cached_probe", lambda _session: (sm.UNKNOWN, 0))
    monkeypatch.setattr(sm, "_load_pkl", lambda: "stale-session")
    sm._state.clear()

    assert sm.ui_session() == {"ok": False, "state": "unknown", "remaining": 0}


def test_previous_process_valid_cache_is_not_authorization(monkeypatch, tmp_path):
    cache = tmp_path / "session-status.json"
    cache.write_text('{"ok": true, "state": "valid", "remaining": 9999, "_cached_at": 1}')
    monkeypatch.setattr(engine, "_UI_SESSION_FILE", cache)

    assert engine._load_ui_session_cache() == {}


def test_completed_biometrics_adopts_session_when_expiry_probe_is_slow(monkeypatch, tmp_path):
    session = _AuthSession()
    monkeypatch.setattr(sm, "SESSION_FILE", str(tmp_path / "session.pkl"))
    monkeypatch.setattr(sm, "_probe", lambda *_a, **_kw: (sm.UNKNOWN, 0))
    sm._pending.update(session=session, location="https://brain.example/biometrics")
    sm._state.clear()

    result = sm.complete_login()

    assert result == {"state": "done", "remaining": 3600}
    assert session.timeout == sm.LOGIN_REQUEST_TIMEOUT
    assert sm._state["session"] is session
    assert (tmp_path / "session.pkl").exists()
