from pathlib import Path

from app.update import signing


def test_certifi_public_ca_bundle_is_allowed_but_other_pem_files_are_rejected(tmp_path: Path):
    ca = tmp_path / "_internal" / "certifi" / "cacert.pem"
    ca.parent.mkdir(parents=True)
    ca.write_text("public CA certificates")
    assert signing.validate_release_tree(tmp_path) == (True, "ok")

    private = tmp_path / "private.pem"
    private.write_text("private material")
    ok, message = signing.validate_release_tree(tmp_path)
    assert not ok
    assert "forbidden runtime/private suffix" in message

