#!/usr/bin/env python3
"""Unit tests for the DEV_PLAN dependency gate in scripts/build.py."""

import importlib.util
import io
import json
import os
import shutil
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[2]
BUILD_SCRIPT = REPO_ROOT / "scripts" / "build.py"


def load_build():
    spec = importlib.util.spec_from_file_location("douxia_build_under_test", str(BUILD_SCRIPT))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class DevDependencyProvisioningTest(unittest.TestCase):
    def setUp(self):
        self.build = load_build()
        self._tmp = tempfile.TemporaryDirectory(prefix="douxia-dev-gate-")
        self.addCleanup(self._tmp.cleanup)
        self.repo = Path(self._tmp.name)
        self.app = self.repo / "douxia-app"
        self.app.mkdir()
        (self.app / "package.json").write_text('{"version": "1.0.3"}', encoding="utf-8")

        self.build.REPO_ROOT = self.repo
        self.build.APP_DIR = "douxia-app"
        self.build.DRY_RUN = False
        self.build.NO_INSTALL = False
        self.build.NO_SDK = False
        self.build.SKIP_INSTALL = False
        env_patcher = patch.dict(os.environ, {"KYLIN_ARTIFACTS_STORE": str(self.repo / "store"),
                                              "KYLINARTIFACTS_SKIP_PULL": ""})
        env_patcher.start()
        self.addCleanup(env_patcher.stop)
        self._create_pinned_sdk_tree()
        self.lines = []
        self.build.log = self.lines.append
        self.calls = []

        def fake_run(cmd, cwd=None, check=True, env=None):
            self.calls.append((list(cmd), cwd))
            self.build.log("  $ " + " ".join(cmd))
            return 0

        self.build.run = fake_run
        for name, value in (
            ("ensure_layout", self.repo / "build" / "windows-x64" / "debug"),
            ("resolve_dev_target", ("windows-x64", "default (test)")),
            ("resolve_version", "v1.0.3"),
        ):
            patcher = patch.object(self.build, name, return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def args(self, **overrides):
        values = dict(target=None, platform=None, version="v1.0.3",
                      no_build=False, no_services=False)
        values.update(overrides)
        return SimpleNamespace(**values)

    def output(self):
        return "\n".join(self.lines)

    def _create_pinned_sdk_tree(self):
        """Healthy pinned @lianxia/sdk tree so the dev preflight passes."""
        sha = "c0042417cde61620e0786dc5506737853449e825614c80afce5a179d25f88391"
        version = "v0.1.15"
        (self.repo / "kylinartifacts.json").write_text(json.dumps({
            "dependencies": [{"product": "lianxia", "version": version,
                              "link": "douxia-app/vendor/lianxia"}],
        }), encoding="utf-8")
        (self.repo / "kylinartifacts.lock").write_text(json.dumps({
            "dependencies": [{"product": "lianxia", "version": version,
                              "link": "douxia-app/vendor/lianxia",
                              "store_entry": "store/lianxia/" + version,
                              "platforms": {"ts-any": {"sha256": sha, "slots": ["ts-any"]}}}],
        }), encoding="utf-8")
        entry = self.repo / "store" / "store" / "lianxia" / version
        (entry / "ts").mkdir(parents=True, exist_ok=True)
        (entry / "ts" / "package.json").write_text(json.dumps({"version": "0.1.15"}), encoding="utf-8")
        (entry / ".kyart-store.json").write_text(json.dumps({"slots": {"ts-any": {"sha256": sha}}}), encoding="utf-8")
        link = self.app / "vendor" / "lianxia"
        link.parent.mkdir(parents=True, exist_ok=True)
        if os.path.lexists(link):
            os.unlink(link)
        os.symlink(entry, link, target_is_directory=True)
        pkg = self.app / "node_modules" / "@lianxia" / "sdk" / "package.json"
        pkg.parent.mkdir(parents=True, exist_ok=True)
        pkg.write_text(json.dumps({"version": "0.1.15"}), encoding="utf-8")

    def create_healthy_dependency_tree(self, host):
        node_modules = self.app / "node_modules"
        if node_modules.exists():
            shutil.rmtree(node_modules)
        (node_modules / "electron-vite").mkdir(parents=True)
        (node_modules / ".bin").mkdir(exist_ok=True)
        (node_modules / ".package-lock.json").write_text("{}", encoding="utf-8")
        shim = "electron-vite.cmd" if host == "windows" else "electron-vite"
        (node_modules / ".bin" / shim).write_text("", encoding="utf-8")
        self._create_pinned_sdk_tree()

    def create_playwright_only_dependency_tree(self):
        (self.app / "node_modules" / "@playwright" / "test").mkdir(parents=True)

    def test_dev_plan_declares_the_named_prepare_hook(self):
        self.assertEqual(self.build.DEV_PLAN["prepare"], "ensure_dev_dependencies")
        self.assertTrue(callable(vars(self.build).get("ensure_dev_dependencies")))

    def test_missing_dependencies_are_installed_before_ready_and_launch(self):
        self.assertEqual(self.build.cmd_dev(self.args()), 0)
        self.assertEqual([cmd for cmd, _ in self.calls],
                         [["npm", "ci"], ["npm", "run", "dev"]])
        self.assertEqual([str(cwd) for _, cwd in self.calls], [str(self.app)] * 2)
        out = self.output()
        self.assertLess(out.index("npm ci"), out.index("dev ready:"))
        self.assertLess(out.index("dev ready:"), out.index("$ npm run dev"))

    def test_skip_install_with_missing_dependencies_fails_before_ready(self):
        self.build.NO_INSTALL = True
        err = io.StringIO()
        with redirect_stderr(err):
            with self.assertRaises(SystemExit) as caught:
                self.build.cmd_dev(self.args())
        self.assertEqual(caught.exception.code, 1)
        self.assertIn("douxia-app", err.getvalue())
        self.assertIn("npm ci", err.getvalue())
        self.assertNotIn("dev ready:", self.output())
        self.assertEqual(self.calls, [])

    def test_dry_run_lists_install_before_launch_and_spawns_nothing(self):
        self.build.DRY_RUN = True
        with patch.object(self.build.subprocess, "run",
                          side_effect=AssertionError("dry-run spawned a process")):
            self.assertEqual(self.build.cmd_dev(self.args()), 0)
        out = self.output()
        self.assertIn("would run: npm ci (cwd: douxia-app)", out)
        self.assertLess(out.index("would run: npm ci"), out.index("would run: npm run dev"))
        self.assertEqual(self.calls, [])

    def test_healthy_dependencies_skip_the_install_on_windows_and_posix(self):
        for host in ("windows", "linux"):
            with self.subTest(host=host):
                self.calls.clear()
                self.lines.clear()
                self.create_healthy_dependency_tree(host)
                with patch.object(self.build.sys, "platform", "win32" if host == "windows" else "linux"):
                    self.assertEqual(self.build.cmd_dev(self.args()), 0)
                self.assertEqual([cmd for cmd, _ in self.calls], [["npm", "run", "dev"]])
                self.assertNotIn("npm ci", self.output())

    def test_playwright_only_dependencies_are_installed_before_ready_and_launch(self):
        self.create_playwright_only_dependency_tree()
        with patch.object(self.build.sys, "platform", "win32"):
            self.assertEqual(self.build.cmd_dev(self.args()), 0)
        self.assertEqual([cmd for cmd, _ in self.calls],
                         [["npm", "ci"], ["npm", "run", "dev"]])
        self.assertEqual([str(cwd) for _, cwd in self.calls], [str(self.app)] * 2)
        out = self.output()
        self.assertLess(out.index("npm ci"), out.index("dev ready:"))
        self.assertLess(out.index("dev ready:"), out.index("$ npm run dev"))

    def test_skip_install_with_partial_dependencies_reports_missing_health_items(self):
        self.create_playwright_only_dependency_tree()
        self.build.NO_INSTALL = True
        for host, shim in (("windows", "electron-vite.cmd"),
                           ("linux", "electron-vite")):
            with self.subTest(host=host):
                err = io.StringIO()
                with patch.object(self.build.sys, "platform", "win32" if host == "windows" else "linux"):
                    with redirect_stderr(err):
                        with self.assertRaises(SystemExit) as caught:
                            self.build.cmd_dev(self.args())
                self.assertEqual(caught.exception.code, 1)
                message = err.getvalue()
                self.assertIn(str(self.app), message)
                self.assertIn(str(self.app / "node_modules" / ".package-lock.json"), message)
                self.assertIn(str(self.app / "node_modules" / "electron-vite"), message)
                self.assertIn(str(self.app / "node_modules" / ".bin" / shim), message)
                self.assertIn("npm ci", message)
                self.assertNotIn("dev ready:", self.output())
                self.assertEqual(self.calls, [])

    def test_dry_run_reinstalls_partial_dependencies_before_launch(self):
        self.create_playwright_only_dependency_tree()
        self.build.DRY_RUN = True
        with patch.object(self.build.sys, "platform", "win32"):
            with patch.object(self.build.subprocess, "run",
                              side_effect=AssertionError("dry-run spawned a process")):
                self.assertEqual(self.build.cmd_dev(self.args()), 0)
        out = self.output()
        self.assertIn("would run: npm ci (cwd: douxia-app)", out)
        self.assertLess(out.index("would run: npm ci"), out.index("would run: npm run dev"))
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
