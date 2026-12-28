#!/usr/bin/env python3
"""Verify published owner-managed candidate through anonymous GHCR APIs only."""
import argparse
import hashlib
import json
import re
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

REPO = "peppa2k3/iot-platform"
BASE = "https://ghcr.io/v2/" + REPO
SOURCE = "https://github.com/" + REPO
VERSION = "1.4-owner-management"
ROLE_LABEL = "io.github.peppa2k3.iot-platform.role"
USERS = {"app": "1000:1000", "provisioner": "10001:10001"}
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
SHA = re.compile(r"[0-9a-f]{40}")
MAX_BYTES = 2 * 1024 * 1024
ACCEPT = ",".join([
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
])


def require(condition):
    if not condition:
        raise ValueError("Public image verification refused")


def check_inputs(role, revision, tag):
    require(role in USERS and bool(SHA.fullmatch(revision)))
    require(bool(re.fullmatch(rf"owner-{role}-{revision}-[0-9]+-[0-9]+", tag)))


def anonymous_token():
    target = "https://ghcr.io/token?service=ghcr.io&scope=repository:" + REPO + ":pull"
    with urlopen(target, timeout=20) as response:
        require(response.status == 200)
        raw = response.read(MAX_BYTES + 1)
    require(len(raw) <= MAX_BYTES)
    token = json.loads(raw)["token"]
    require(isinstance(token, str) and 0 < len(token) <= 16384)
    return token


def request(path, token):
    return urlopen(Request(BASE + path, headers={"Authorization": "Bearer " + token,
                                                  "Accept": ACCEPT}), timeout=20)


def require_absent(tag):
    """Fail closed if a supposedly immutable run tag already exists."""
    token = anonymous_token()
    try:
        with request("/manifests/" + tag, token):
            raise ValueError("Run publication tag already exists")
    except HTTPError as err:
        if err.code != 404:
            raise


def fetch(path, token, expected, manifest=False):
    require(bool(DIGEST.fullmatch(expected)))
    with request(path, token) as response:
        raw = response.read(MAX_BYTES + 1)
        require(response.status == 200 and len(raw) <= MAX_BYTES)
        if manifest:
            require(response.headers.get("Docker-Content-Digest") == expected)
    require("sha256:" + hashlib.sha256(raw).hexdigest() == expected)
    return json.loads(raw)


def push_digest(log, tag):
    hits = re.findall(r"^" + re.escape(tag) + r": digest: (sha256:[a-f0-9]{64}) size: [0-9]+$",
                      log, re.M)
    require(len(hits) == 1)
    return hits[0]


def verify(role, revision, tag, digest, tested_image_id):
    check_inputs(role, revision, tag)
    require(bool(DIGEST.fullmatch(digest)) and bool(DIGEST.fullmatch(tested_image_id)))
    token = anonymous_token()
    fetch("/manifests/" + tag, token, digest, True)
    manifest = fetch("/manifests/" + digest, token, digest, True)
    # Docker containerd may expose an OCI manifest/index ID, whereas the
    # classic image store exposes the image config ID. Accept only the exact
    # fetched outer or selected linux/amd64 manifest, or its exact config.
    manifest_ids = {digest}
    if "manifests" in manifest:
        images = [entry for entry in manifest["manifests"]
                  if entry.get("platform", {}).get("os") == "linux"
                  and entry.get("platform", {}).get("architecture") == "amd64"]
        require(len(images) == 1)
        child = images[0]["digest"]
        manifest = fetch("/manifests/" + child, token, child, True)
        manifest_ids.add(child)
    config_digest = manifest["config"]["digest"]
    require(tested_image_id in manifest_ids | {config_digest})
    config = fetch("/blobs/" + config_digest, token, config_digest)
    labels = config["config"]["Labels"]
    require((config["os"], config["architecture"], config["config"]["User"],
             labels.get("org.opencontainers.image.revision"),
             labels.get("org.opencontainers.image.source"),
             labels.get("org.opencontainers.image.version"), labels.get(ROLE_LABEL))
            == ("linux", "amd64", USERS[role], revision, SOURCE, VERSION, role))
    return "ghcr.io/" + REPO + "@" + digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--role", required=True, choices=sorted(USERS))
    parser.add_argument("--revision", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--require-absent", action="store_true")
    parser.add_argument("--image-id")
    parser.add_argument("--push-log", type=Path)
    parser.add_argument("--manifest-digest", help="Exact already-published manifest digest for read-only recovery")
    args = parser.parse_args()
    try:
        check_inputs(args.role, args.revision, args.tag)
        if args.require_absent:
            require(args.image_id is None and args.push_log is None and args.manifest_digest is None)
            require_absent(args.tag)
            return
        require(args.image_id is not None and ((args.push_log is None) != (args.manifest_digest is None)))
        if args.push_log is not None:
            require(args.push_log.stat().st_size <= MAX_BYTES)
            digest = push_digest(args.push_log.read_text(), args.tag)
        else:
            digest = args.manifest_digest
            require(bool(DIGEST.fullmatch(digest)))
        for attempt in range(3):
            try:
                ref = verify(args.role, args.revision, args.tag, digest, args.image_id)
                print(ref)
                return
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(4)
    except Exception:
        # Registry errors may include auth details; no token, headers, response
        # bytes or exception bodies belong in CI logs.
        parser.exit(1, "Public immutable owner candidate verification failed.\n")


if __name__ == "__main__":
    main()
