#!/usr/bin/env python3
"""Run a command with a process-scoped non-interactive Git credential env."""
import os
import subprocess
import sys


def non_interactive_git_env(env=None, allow_gui_cred=None):
    base = dict(os.environ if env is None else env)
    base["GIT_TERMINAL_PROMPT"] = "0"
    if allow_gui_cred is None:
        allow_gui_cred = os.environ.get("KYLIN_ALLOW_GUI_CRED") == "1"
    if allow_gui_cred:
        # Remove static credential.helper entries injected by CI so the real
        # host helper chain is restored under the documented opt-out.
        try:
            count = int(base.get("GIT_CONFIG_COUNT", "0") or 0)
        except ValueError:
            count = 0
        kept = []
        for i in range(count):
            key = base.get("GIT_CONFIG_KEY_%d" % i)
            value = base.get("GIT_CONFIG_VALUE_%d" % i, "")
            if key == "credential.helper" and value == "":
                continue
            kept.append((key, value))
        for i in range(count):
            base.pop("GIT_CONFIG_KEY_%d" % i, None)
            base.pop("GIT_CONFIG_VALUE_%d" % i, None)
        for i, (key, value) in enumerate(kept):
            base["GIT_CONFIG_KEY_%d" % i] = key
            base["GIT_CONFIG_VALUE_%d" % i] = value
        base["GIT_CONFIG_COUNT"] = str(len(kept))
        return base
    try:
        n = int(base.get("GIT_CONFIG_COUNT", "0") or 0)
    except ValueError:
        n = 0
    base["GIT_CONFIG_KEY_%d" % n] = "credential.helper"
    base["GIT_CONFIG_VALUE_%d" % n] = ""
    base["GIT_CONFIG_COUNT"] = str(n + 1)
    return base


def main():
    argv = sys.argv[1:]
    if not argv:
        sys.exit("usage: with_git_env.py <command> [args...]")
    result = subprocess.run(argv, check=False, env=non_interactive_git_env())
    sys.exit(result.returncode)


if __name__ == "__main__":
    main()
