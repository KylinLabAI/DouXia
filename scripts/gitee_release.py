#!/usr/bin/env python3
"""gitee-release channel CLI — the Gitee OpenAPI v5 target behind `build.py publish --channels gitee-release`.

The build script owns one executable target per declared channel
(`config.yaml` app.distribution.channels). GitHub ships a native CLI (`gh`);
Gitee has none, so this thin wrapper exposes the same verb shape:

    python3 scripts/gitee_release.py gitee release create --owner O --repo R --tag vX.Y.Z --name vX.Y.Z
    python3 scripts/gitee_release.py gitee release upload --owner O --repo R --tag vX.Y.Z --file A [--file B ...]

Auth: `GITEE_RELEASE_TOKEN` (the release hub receives it as a repo secret).
The commands are idempotent — creating an existing release is a no-op and an
asset is uploaded only when its name is missing from the release.
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://gitee.com/api/v5"


def _token():
    token = os.environ.get("GITEE_RELEASE_TOKEN", "").strip()
    if not token:
        sys.exit("gitee_release: GITEE_RELEASE_TOKEN is not set")
    return token


def _call(method, url, data=None, headers=None):
    request = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            body = response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")
        sys.exit("gitee_release: %s %s failed (%s): %s" % (method, url, error.code, detail))
    except urllib.error.URLError as error:
        sys.exit("gitee_release: %s %s failed: %s" % (method, url, error.reason))
    return json.loads(body) if body.strip() else {}


def _release(owner, repo, tag):
    url = "%s/repos/%s/%s/releases/tags/%s" % (API, owner, repo, urllib.parse.quote(tag, safe=""))
    try:
        return _call("GET", url + "?access_token=" + urllib.parse.quote(_token(), safe=""))
    except SystemExit:
        return None


def cmd_create(args):
    existing = _release(args.owner, args.repo, args.tag)
    if existing:
        print("gitee release %s already exists (id=%s)" % (args.tag, existing.get("id")))
        return
    payload = urllib.parse.urlencode({
        "access_token": _token(),
        "tag_name": args.tag,
        "name": args.name or args.tag,
        "body": args.body or "",
        "target_commitish": args.target,
        "prerelease": "true" if "-rc" in args.tag else "false",
    }).encode()
    url = "%s/repos/%s/%s/releases" % (API, args.owner, args.repo)
    created = _call("POST", url, data=payload,
                    headers={"Content-Type": "application/x-www-form-urlencoded"})
    print("gitee release %s created (id=%s)" % (args.tag, created.get("id")))


def _multipart(fields, files):
    boundary = "----douxia-gitee-%s" % os.urandom(8).hex()
    chunks = []
    for key, value in fields.items():
        chunks.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n"
                       % (boundary, key, value)).encode())
    for path in files:
        path = Path(path)
        chunks.append(("--%s\r\nContent-Disposition: form-data; name=\"file\"; filename=\"%s\"\r\n"
                       "Content-Type: application/octet-stream\r\n\r\n"
                       % (boundary, path.name)).encode())
        chunks.append(path.read_bytes())
        chunks.append(b"\r\n")
    chunks.append(("--%s--\r\n" % boundary).encode())
    return b"".join(chunks), "multipart/form-data; boundary=%s" % boundary


def cmd_upload(args):
    release = _release(args.owner, args.repo, args.tag)
    if not release:
        sys.exit("gitee release %s does not exist — run `gitee release create` first" % args.tag)
    attached = {item.get("name") for item in release.get("assets") or []}
    pending = [path for path in args.file if Path(path).name not in attached]
    for path in args.file:
        if Path(path).name in attached:
            print("  skip already-attached %s" % Path(path).name)
    if not pending:
        print("gitee release %s already carries every requested asset" % args.tag)
        return
    body, content_type = _multipart({"access_token": _token()}, pending)
    url = "%s/repos/%s/%s/releases/%s/attach_files" % (API, args.owner, args.repo, release["id"])
    _call("POST", url, data=body, headers={"Content-Type": content_type})
    print("gitee release %s: uploaded %d asset(s)" % (args.tag, len(pending)))


def main(argv=None):
    parser = argparse.ArgumentParser(prog="gitee release", description=__doc__)
    verbs = parser.add_subparsers(dest="action", required=True)
    for name in ("create", "upload"):
        sub = verbs.add_parser(name)
        sub.add_argument("--owner", required=True)
        sub.add_argument("--repo", required=True)
        sub.add_argument("--tag", required=True)
        if name == "create":
            sub.add_argument("--name", default="")
            sub.add_argument("--body", default="")
            sub.add_argument("--target", default="master")
        else:
            sub.add_argument("--file", action="append", required=True)
    args = parser.parse_args(argv)
    {"create": cmd_create, "upload": cmd_upload}[args.action](args)
    return 0


if __name__ == "__main__":
    # Accept the `gitee release <verb>` shape build.py uses, and a bare `<verb>`.
    raw = sys.argv[1:]
    if raw[:2] == ["gitee", "release"]:
        raw = raw[2:]
    sys.exit(main(raw))
