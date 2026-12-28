"""Unit tests for TODO-048 pinned LianXia SDK preflight and verified local-store relink."""

import importlib.util
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SHA = "c0042417cde61620e0786dc5506737853449e825614c80afce5a179d25f88391"
VERSION = "v0.1.15"


def _load(name, rel):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


BUILD = _load("douxia_build_sdk_preflight", "scripts/build.py")
PULL = _load("douxia_pull_sdk_preflight", "scripts/pull-lianxia.py")


def _fake_tree(tmp_path, monkeypatch, installed_version="0.1.15", store_sha=SHA, link_version=VERSION):
    """Build an isolated manifest/lock/store/vendor/node_modules tree."""
    monkeypatch.setattr(BUILD, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(PULL, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(PULL, "LINK_DIR", tmp_path / "douxia-app" / "vendor" / "lianxia")
    monkeypatch.setenv("KYLIN_ARTIFACTS_STORE", str(tmp_path / "store"))
    monkeypatch.setenv("KYLINARTIFACTS_SKIP_PULL", "")
    monkeypatch.setattr(BUILD, "NO_SDK", False)
    monkeypatch.setattr(BUILD, "NO_INSTALL", False)
    monkeypatch.setattr(BUILD, "SKIP_INSTALL", False)
    monkeypatch.setattr(BUILD, "DRY_RUN", False)

    (tmp_path / "kylinartifacts.json").write_text(json.dumps({
        "schema_version": "1.0.0",
        "dependencies": [{"product": "lianxia", "version": VERSION,
                          "link": "douxia-app/vendor/lianxia", "languages": ["ts"]}],
    }), encoding="utf-8")
    (tmp_path / "kylinartifacts.lock").write_text(json.dumps({
        "schema_version": "2.0.0",
        "dependencies": [{
            "product": "lianxia", "version": VERSION, "link": "douxia-app/vendor/lianxia",
            "store_entry": "store/lianxia/" + VERSION,
            "platforms": {"ts-any": {"sha256": SHA, "slots": ["ts-any"]}},
        }],
    }), encoding="utf-8")

    entry = tmp_path / "store" / "store" / "lianxia" / VERSION
    (entry / "ts").mkdir(parents=True, exist_ok=True)
    (entry / "ts" / "package.json").write_text(json.dumps({"name": "@lianxia/sdk", "version": "0.1.15"}), encoding="utf-8")
    (entry / ".kyart-store.json").write_text(json.dumps({"slots": {"ts-any": {"sha256": store_sha}}}), encoding="utf-8")

    stale = tmp_path / "store" / "store" / "lianxia" / "v0.1.0"
    (stale / "ts").mkdir(parents=True, exist_ok=True)
    (stale / "ts" / "package.json").write_text(json.dumps({"name": "@lianxia/sdk", "version": "0.1.0"}), encoding="utf-8")
    (stale / ".kyart-store.json").write_text(json.dumps({"slots": {"ts-any": {"sha256": "b" * 64}}}), encoding="utf-8")

    link = tmp_path / "douxia-app" / "vendor" / "lianxia"
    link.parent.mkdir(parents=True, exist_ok=True)
    target = tmp_path / "store" / "store" / "lianxia" / link_version
    os.symlink(target, link, target_is_directory=True)

    pkg = tmp_path / "douxia-app" / "node_modules" / "@lianxia" / "sdk" / "package.json"
    pkg.parent.mkdir(parents=True, exist_ok=True)
    if installed_version is not None:
        pkg.write_text(json.dumps({"name": "@lianxia/sdk", "version": installed_version}), encoding="utf-8")
    return entry


def test_healthy_pinned_sdk_passes_preflight(tmp_path, monkeypatch):
    _fake_tree(tmp_path, monkeypatch)
    assert BUILD._lianxia_sdk_mismatch() is None
    BUILD.ensure_pinned_lianxia_sdk()


def test_stale_installed_version_and_vendor_link_are_detected(tmp_path, monkeypatch):
    _fake_tree(tmp_path, monkeypatch, installed_version="0.1.0", link_version="v0.1.0")
    expected, observed, reason = BUILD._lianxia_sdk_mismatch()
    assert expected == VERSION
    assert observed == "0.1.0"
    assert "version mismatch" in reason


def test_sha256_mismatch_fails_closed(tmp_path, monkeypatch):
    _fake_tree(tmp_path, monkeypatch, store_sha="d" * 64)
    assert BUILD._lianxia_sdk_mismatch()[2] == "store sha256 mismatch"
    assert PULL._verified_local_store_link() is False


def test_stale_preflight_fails_closed_with_actionable_message_when_restore_disabled(tmp_path, monkeypatch):
    _fake_tree(tmp_path, monkeypatch, installed_version="0.1.0", link_version="v0.1.0")
    monkeypatch.setenv("KYLINARTIFACTS_SKIP_PULL", "1")
    messages = []
    monkeypatch.setattr(BUILD, "log", lambda msg: messages.append(msg))
    from contextlib import redirect_stderr
    import io
    err = io.StringIO()
    with redirect_stderr(err):
        try:
            BUILD.ensure_pinned_lianxia_sdk()
            raise AssertionError("expected fail-closed SystemExit")
        except SystemExit as exc:
            assert exc.code == 1
    text = err.getvalue()
    assert VERSION in text
    assert "0.1.0" in text
    assert "scripts/pull-lianxia.py" in text
    assert any("expected" in line and "observed" in line for line in messages)


def test_stale_preflight_restores_via_canonical_pull(tmp_path, monkeypatch):
    entry = _fake_tree(tmp_path, monkeypatch, installed_version="0.1.0", link_version="v0.1.0")
    calls = []
    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        # Simulate pull-lianxia.py verified relink + materialize-lianxia.mjs.
        link = tmp_path / "douxia-app" / "vendor" / "lianxia"
        os.unlink(link)
        os.symlink(entry, link, target_is_directory=True)
        (tmp_path / "douxia-app" / "node_modules" / "@lianxia" / "sdk" / "package.json").write_text(
            json.dumps({"version": "0.1.15"}), encoding="utf-8")
        return 0
    monkeypatch.setattr(BUILD, "run", fake_run)
    BUILD.ensure_pinned_lianxia_sdk()
    assert len(calls) == 1
    assert "pull-lianxia.py" in calls[0][-1]
    assert BUILD._lianxia_sdk_mismatch() is None


def test_no_sdk_explicitly_skips_preflight(tmp_path, monkeypatch):
    _fake_tree(tmp_path, monkeypatch, installed_version="0.1.0", link_version="v0.1.0")
    monkeypatch.setattr(BUILD, "NO_SDK", True)
    messages = []
    monkeypatch.setattr(BUILD, "log", lambda msg: messages.append(msg))
    BUILD.ensure_pinned_lianxia_sdk()
    assert any("--no-sdk: skipping LianXia SDK version preflight" in line for line in messages)


def test_verified_local_store_link_works_without_ci_or_kyart(tmp_path, monkeypatch):
    entry = _fake_tree(tmp_path, monkeypatch, installed_version="0.1.0", link_version="v0.1.0")
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.setattr(PULL, "_materialize_sdk", lambda: True)
    logs = []
    monkeypatch.setattr(PULL, "log", lambda msg: logs.append(msg))
    assert PULL._verified_local_store_link() is True
    link = tmp_path / "douxia-app" / "vendor" / "lianxia"
    assert os.path.normcase(os.path.realpath(link)) == os.path.normcase(os.path.realpath(entry))
    assert any("no remote query" in line for line in logs)


def test_pull_main_dev_offline_relink_skips_kyart_and_materializes(tmp_path, monkeypatch):
    entry = _fake_tree(tmp_path, monkeypatch, installed_version="0.1.0", link_version="v0.1.0")
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.setattr(PULL, "dependency_action", lambda *a, **kw: ("install", "stale"))
    monkeypatch.setattr(PULL, "resolve_kyart", lambda *a, **kw: (_ for _ in ()).throw(
        AssertionError("offline relink must not resolve kyart")))
    materialized = []
    monkeypatch.setattr(PULL, "_materialize_sdk", lambda: materialized.append(True) or True)
    monkeypatch.setattr(sys, "argv", ["pull-lianxia.py"])
    assert PULL.main() is None
    link = tmp_path / "douxia-app" / "vendor" / "lianxia"
    assert os.path.normcase(os.path.realpath(link)) == os.path.normcase(os.path.realpath(entry))
    assert materialized == [True]


def test_dry_run_dev_and_build_print_preflight_without_side_effects(tmp_path, monkeypatch):
    import subprocess
    env = dict(os.environ, KYLIN_ARTIFACTS_STORE=str(tmp_path / "store"))
    for subcmd in ("dev", "build"):
        proc = subprocess.run([sys.executable, str(ROOT / "scripts" / "build.py"), subcmd, "--dry-run"],
                              cwd=str(ROOT), env=env, capture_output=True, text=True, check=False)
        assert proc.returncode == 0, proc.stderr
        assert "would preflight @lianxia/sdk" in proc.stdout
