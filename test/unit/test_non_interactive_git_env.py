"""Tests for DouXia's non-interactive dependency bootstrap contract."""
import importlib.util
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]


def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


BUILD = load("douxia_build", "scripts/build.py")
PULL_MASK = load("douxia_pull_mask", "scripts/pull-kylinmask.py")
PULL_LIANXIA = load("douxia_pull_lianxia", "scripts/pull-lianxia.py")
WRAPPER = load("douxia_with_git_env", "scripts/with_git_env.py")
MODULES = (BUILD, PULL_MASK, PULL_LIANXIA, WRAPPER)


@mock.patch.dict(os.environ, {"KYLIN_ALLOW_GUI_CRED": "", "KYLINARTIFACTS_SKIP_PULL": ""}, clear=False)
class EnvTests(unittest.TestCase):
    def test_default_appends_helper_after_existing_config(self):
        env = {"GIT_CONFIG_COUNT": "2", "GIT_CONFIG_KEY_0": "http.proxy",
               "GIT_CONFIG_VALUE_0": "http://proxy.invalid",
               "GIT_CONFIG_KEY_1": "https.proxy",
               "GIT_CONFIG_VALUE_1": "http://proxy.invalid"}
        for module in MODULES:
            with self.subTest(module=module.__name__):
                got = module.non_interactive_git_env(env, allow_gui_cred=False)
                self.assertEqual(got["GIT_CONFIG_COUNT"], "3")
                self.assertEqual(got["GIT_CONFIG_VALUE_0"], "http://proxy.invalid")
                self.assertEqual(got["GIT_CONFIG_KEY_2"], "credential.helper")
                self.assertEqual(got["GIT_CONFIG_VALUE_2"], "")
                self.assertEqual(got["GIT_TERMINAL_PROMPT"], "0")

    def test_all_helpers_remove_static_empty_helper_on_opt_out(self):
        env = {"GIT_CONFIG_COUNT": "2", "GIT_CONFIG_KEY_0": "http.proxy",
               "GIT_CONFIG_VALUE_0": "http://proxy.invalid",
               "GIT_CONFIG_KEY_1": "credential.helper", "GIT_CONFIG_VALUE_1": ""}
        for module in MODULES:
            with self.subTest(module=module.__name__):
                got = module.non_interactive_git_env(env, allow_gui_cred=True)
                self.assertEqual(got["GIT_CONFIG_COUNT"], "1")
                self.assertEqual(got["GIT_CONFIG_KEY_0"], "http.proxy")
                self.assertNotIn("GIT_CONFIG_KEY_1", got)

    def test_wrapper_opt_out_removes_static_empty_helper(self):
        env = {"GIT_CONFIG_COUNT": "2", "GIT_CONFIG_KEY_0": "http.proxy",
               "GIT_CONFIG_VALUE_0": "http://proxy.invalid",
               "GIT_CONFIG_KEY_1": "credential.helper", "GIT_CONFIG_VALUE_1": ""}
        got = WRAPPER.non_interactive_git_env(env, allow_gui_cred=True)
        self.assertEqual(got["GIT_CONFIG_COUNT"], "1")
        self.assertEqual(got["GIT_CONFIG_KEY_0"], "http.proxy")
        self.assertNotIn("GIT_CONFIG_KEY_1", got)

    def test_pre_release_check_wraps_kyart_calls(self):
        text = (ROOT / "scripts" / "pre-release-check.sh").read_text(encoding="utf-8")
        self.assertNotIn("\nkyart install --frozen --strict", text)
        self.assertNotIn("\nkyart guard --dev --remote-check", text)
        self.assertIn("with_git_env.py kyart install --frozen --strict", text)
        self.assertIn("with_git_env.py kyart guard --dev --remote-check", text)

    def test_pull_lianxia_conflict_fails_before_skip_env(self):
        with mock.patch("sys.argv", ["pull-lianxia.py", "--force-install", "--skip-install"]), \
                mock.patch.dict(os.environ, {"KYLINARTIFACTS_SKIP_PULL": "1"}), \
                self.assertRaises(SystemExit):
            PULL_LIANXIA.main()

    def test_opt_out_from_environment(self):
        for module in MODULES:
            with self.subTest(module=module.__name__), \
                    mock.patch.dict(os.environ, {"KYLIN_ALLOW_GUI_CRED": "1"}):
                got = module.non_interactive_git_env({"GIT_CONFIG_COUNT": "0"})
                self.assertEqual(got["GIT_CONFIG_COUNT"], "0")
                self.assertNotIn("GIT_CONFIG_KEY_0", got)
                self.assertEqual(got["GIT_TERMINAL_PROMPT"], "0")

    def test_workflows_use_wrapper_and_have_no_bare_env(self):
        for rel in (".github/workflows/ci.yml", ".github/workflows/release.yml",
                    ".woodpecker/ci-macos.yaml", ".woodpecker/release-macos.yaml",
                    ".woodpecker/ci-windows.yaml", ".woodpecker/release-windows.yaml",
                    ".woodpecker/ci-hub.yaml", ".woodpecker/release-hub.yaml"):
            with self.subTest(workflow=rel):
                text = (ROOT / rel).read_text(encoding="utf-8")
                self.assertNotIn("\n        env:\n        run:", text)
                if "kyart.py" in text:
                    self.assertIn("with_git_env.py", text)

    def test_pull_kylinmask_clone_call_site(self):
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(PULL_MASK.Path, "cwd", return_value=Path(tmp)), \
                mock.patch.object(PULL_MASK.shutil, "which", return_value="/usr/bin/git"), \
                mock.patch.object(PULL_MASK.subprocess, "run",
                                  return_value=mock.Mock(returncode=0)) as proc, \
                mock.patch.dict(os.environ, {"KYLINARTIFACTS_DIR": "", "KYLIN_OPC_DIR": ""}):
            self.assertIsNone(PULL_MASK.resolve_kyart(None))
            self.assertEqual(proc.call_args.args[0][:2], ["git", "clone"])
            self.assertEqual(proc.call_args.kwargs["env"]["GIT_CONFIG_KEY_0"], "credential.helper")

    def test_github_workflow_provisioning_clones_are_wrapped(self):
        for rel in (".github/workflows/ci.yml", ".github/workflows/release.yml"):
            with self.subTest(workflow=rel):
                text = (ROOT / rel).read_text(encoding="utf-8")
                self.assertNotIn("        run: git clone --depth 1 ", text)
                self.assertIn("run: python3 scripts/with_git_env.py git clone --depth 1 ", text)

    def test_pull_lianxia_readiness_is_fail_closed_and_uses_repo_root(self):
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(PULL_LIANXIA, "REPO_ROOT", Path(tmp)), \
                mock.patch.dict(os.environ, {"KYLIN_ARTIFACTS_STORE": tmp + "/store"}):
            root = Path(tmp)
            entry = root / "store" / "store" / "lianxia" / "v1.0.0"
            entry.mkdir(parents=True)
            (entry / "ts").mkdir()
            (entry / "ts" / "package.json").write_text("{}", encoding="utf-8")
            (entry / ".kyart-store.json").write_text(json.dumps({
                "slots": {"ts-any": {"sha256": "a" * 64}}}), encoding="utf-8")
            link = root / "douxia-app" / "vendor" / "lianxia"
            link.parent.mkdir(parents=True)
            os.symlink(entry, link)
            (root / "kylinartifacts.json").write_text(json.dumps({
                "dependencies": [{"product": "lianxia", "version": "v1.0.0",
                                  "link": "douxia-app/vendor/lianxia"}]}), encoding="utf-8")
            (root / "kylinartifacts.lock").write_text(json.dumps({
                "dependencies": [{"product": "lianxia", "version": "v1.0.0",
                                  "link": "douxia-app/vendor/lianxia",
                                  "store_entry": "store/lianxia/v1.0.0",
                                  "platforms": {"ts-any": {"sha256": "a" * 64,
                                                           "slots": ["ts-any"]}}}]}), encoding="utf-8")
            self.assertEqual(PULL_LIANXIA.dependency_readiness(root), (True, "ready"))
            (entry / "ts" / "package.json").unlink()
            self.assertNotEqual(PULL_LIANXIA.dependency_readiness(root), (True, "ready"))

    def test_pull_lianxia_main_uses_repo_root_from_npm_cwd(self):
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(PULL_LIANXIA, "REPO_ROOT", Path(tmp)), \
                mock.patch.object(PULL_LIANXIA, "dependency_action",
                                  return_value=("skip", "ready")) as action, \
                mock.patch.object(PULL_LIANXIA, "resolve_kyart") as resolver, \
                mock.patch("sys.argv", ["pull-lianxia.py"]), \
                mock.patch.dict(os.environ, {"CI": ""}):
            self.assertIsNone(PULL_LIANXIA.main())
            self.assertEqual(action.call_args.args[0], Path(tmp))
            resolver.assert_not_called()

    def test_pull_lianxia_rejects_plain_directory_copy(self):
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(PULL_LIANXIA, "REPO_ROOT", Path(tmp)), \
                mock.patch.dict(os.environ, {"KYLIN_ARTIFACTS_STORE": tmp + "/store"}):
            root = Path(tmp)
            entry = root / "store" / "store" / "lianxia" / "v1.0.0"
            (entry / "ts").mkdir(parents=True)
            (entry / "ts" / "package.json").write_text("{}", encoding="utf-8")
            (entry / ".kyart-store.json").write_text(json.dumps({
                "slots": {"ts-any": {"sha256": "a" * 64}}}), encoding="utf-8")
            link = root / "douxia-app" / "vendor" / "lianxia"
            shutil.copytree(entry, link)
            (root / "kylinartifacts.json").write_text(json.dumps({
                "dependencies": [{"product": "lianxia", "version": "v1.0.0",
                                  "link": "douxia-app/vendor/lianxia"}]}), encoding="utf-8")
            (root / "kylinartifacts.lock").write_text(json.dumps({
                "dependencies": [{"product": "lianxia", "version": "v1.0.0",
                                  "link": "douxia-app/vendor/lianxia",
                                  "store_entry": "store/lianxia/v1.0.0",
                                  "platforms": {"ts-any": {"sha256": "a" * 64,
                                                           "slots": ["ts-any"]}}}]}), encoding="utf-8")
            self.assertNotEqual(PULL_LIANXIA.dependency_readiness(root), (True, "ready"))

    def test_pull_lianxia_clone_and_dev_list_call_sites(self):
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(PULL_LIANXIA.tempfile, "gettempdir", return_value=tmp), \
                mock.patch.object(PULL_LIANXIA.shutil, "which", return_value="/usr/bin/git"), \
                mock.patch.object(PULL_LIANXIA.subprocess, "run",
                                  return_value=mock.Mock(returncode=0)) as proc, \
                mock.patch.dict(os.environ, {"KYLINARTIFACTS_DIR": "", "KYLIN_OPC_DIR": ""}):
            with self.assertRaises(SystemExit):
                PULL_LIANXIA.resolve_kyart(None)
            self.assertEqual(proc.call_args.args[0][:2], ["git", "clone"])
            self.assertEqual(proc.call_args.kwargs["env"]["GIT_CONFIG_KEY_0"], "credential.helper")
        with mock.patch.object(PULL_LIANXIA.subprocess, "run",
                               return_value=mock.Mock(returncode=0)) as proc:
            PULL_LIANXIA._run_kyart(["python3", "kyart.py", "dev", "list"])
            self.assertEqual(proc.call_args.kwargs["env"]["GIT_CONFIG_KEY_0"], "credential.helper")

    def test_build_publish_call_site(self):
        with mock.patch.object(BUILD.subprocess, "run",
                               return_value=mock.Mock(returncode=0)) as proc:
            BUILD.run(["python3", "scripts/kyart.py", "publish", "--product", "douxia"])
            self.assertEqual(proc.call_args.kwargs["env"]["GIT_CONFIG_KEY_0"], "credential.helper")

    def test_pull_kylinmask_install_call_site(self):
        with mock.patch.object(PULL_MASK.subprocess, "run",
                               return_value=mock.Mock(returncode=0)) as proc, \
                mock.patch.object(PULL_MASK, "resolve_kyart", return_value=Path("/tmp/kyart.py")), \
                mock.patch.object(PULL_MASK, "ensure_manifest"), \
                mock.patch.object(PULL_MASK, "dependency_action",
                                  return_value=("install", "forced by test")), \
                mock.patch.object(PULL_MASK, "_dereference_link"), \
                mock.patch("sys.argv", ["pull-kylinmask.py"]):
            self.assertEqual(PULL_MASK.main(), 0)
            self.assertEqual(proc.call_args.kwargs["env"]["GIT_CONFIG_VALUE_0"], "")

    def test_wrapper_execs_command_with_scoped_env(self):
        with mock.patch.object(WRAPPER.subprocess, "run",
                               return_value=mock.Mock(returncode=0)) as proc:
            with mock.patch("sys.argv", ["with_git_env.py", "git", "clone", "url", "dest"]), \
                    self.assertRaises(SystemExit) as caught:
                WRAPPER.main()
            self.assertEqual(caught.exception.code, 0)
            self.assertEqual(proc.call_args.args[0], ["git", "clone", "url", "dest"])
            self.assertEqual(proc.call_args.kwargs["env"]["GIT_CONFIG_KEY_0"], "credential.helper")

    def test_pull_lianxia_runner_call_site(self):
        with mock.patch.object(PULL_LIANXIA.subprocess, "run",
                               return_value=mock.Mock(returncode=0)) as proc:
            PULL_LIANXIA._run_kyart(["python3", "kyart.py", "install"])
            self.assertEqual(proc.call_args.kwargs["env"]["GIT_CONFIG_KEY_0"], "credential.helper")

    def test_build_run_scopes_only_bootstrap_commands(self):
        with mock.patch.object(BUILD.subprocess, "run",
                               return_value=mock.Mock(returncode=0)) as proc:
            BUILD.run(["python3", "/opt/KylinArtifacts/scripts/kyart.py", "install", "--frozen"],
                      cwd=Path("/tmp"))
            self.assertEqual(proc.call_args.kwargs["env"]["GIT_CONFIG_KEY_0"], "credential.helper")
            proc.reset_mock()
            with mock.patch.object(BUILD.shutil, "which", return_value="/usr/bin/python3"):
                BUILD.run(["python3", "-c", "pass"], cwd=Path("/tmp"))
            self.assertIsNone(proc.call_args.kwargs.get("env"))


class ReadinessTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        BUILD.REPO_ROOT = self.root
        self.store = self.root / "store-root"
        self.host = BUILD.host_native()
        self.entry = self.store / "store" / "kylinmask" / "v1.0.0"
        self.entry.mkdir(parents=True)
        (self.entry / "lib" / self.host).mkdir(parents=True)
        (self.entry / "lib" / self.host / "libkylinmask.dylib").write_text("core", encoding="utf-8")
        (self.entry / "ts").mkdir()
        (self.entry / "ts" / "index.js").write_text("// ts", encoding="utf-8")
        index = {"slots": {self.host: {"sha256": "a" * 64}, "ts-any": {"sha256": "b" * 64}}}
        (self.entry / BUILD.SLOT_INDEX).write_text(json.dumps(index), encoding="utf-8")
        self.link = self.root / "douxia-app" / "vendor" / "kylinmask"
        self.link.parent.mkdir(parents=True)
        os.symlink(self.entry, self.link)
        self.write_contract()

    def tearDown(self):
        self.tmp.cleanup()

    def write_contract(self, sha="a" * 64):
        slots = [self.host, "ts-any"]
        (self.root / "kylinartifacts.json").write_text(json.dumps({
            "dependencies": [{"product": "kylinmask", "version": "v1.0.0",
                              "link": "douxia-app/vendor/kylinmask"}]}), encoding="utf-8")
        (self.root / "kylinartifacts.lock").write_text(json.dumps({
            "dependencies": [{"product": "kylinmask", "version": "v1.0.0",
                              "link": "douxia-app/vendor/kylinmask",
                              "store_entry": "store/kylinmask/v1.0.0",
                              "platforms": {self.host: {"sha256": sha, "slots": slots}}}]}), encoding="utf-8")

    def test_ready_and_flags(self):
        with mock.patch.dict(os.environ, {"KYLIN_ARTIFACTS_STORE": str(self.store)}):
            self.assertEqual(BUILD.dependency_readiness(), (True, "ready"))
            self.assertEqual(BUILD.dependency_action()[0], "skip")
            with mock.patch.object(BUILD, "SKIP_INSTALL", True):
                self.assertEqual(BUILD.dependency_action()[0], "skip")
            with mock.patch.object(BUILD, "FORCE_INSTALL", True):
                self.assertEqual(BUILD.dependency_action()[0], "install")

    def test_wrong_sha_restores(self):
        self.write_contract(sha="b" * 64)
        with mock.patch.dict(os.environ, {"KYLIN_ARTIFACTS_STORE": str(self.store)}):
            self.assertEqual(BUILD.dependency_action()[0], "install")


if __name__ == "__main__":
    unittest.main()
