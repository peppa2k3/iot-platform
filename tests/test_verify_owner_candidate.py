import hashlib
import json
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from scripts import verify_owner_candidate as v

REV = "a" * 40
TAG = "owner-app-" + REV + "-123-1"
D1 = "sha256:" + "1" * 64
D2 = "sha256:" + "2" * 64
D3 = "sha256:" + "3" * 64


class FixtureResponse:
    status = 200
    def __init__(self, raw, digest):
        self.raw = raw
        self.headers = {"Docker-Content-Digest": digest}
    def __enter__(self):
        return self
    def __exit__(self, *ignored):
        pass
    def read(self, limit):
        return self.raw[:limit]


class CandidateVerificationTests(unittest.TestCase):
    def test_run_unique_tag_and_strict_push_result(self):
        v.check_inputs("app", REV, TAG)
        self.assertEqual(v.push_digest(f"layer: Pushed\n{TAG}: digest: {D1} size: 99\n", TAG), D1)
        for tag in ("latest", "owner-provisioner-" + REV + "-123-1", TAG + "-other"):
            with self.assertRaises(ValueError):
                v.check_inputs("app", REV, tag)
        for log in ("pushed", f"{TAG}: digest: {D1} size: 99\n" * 2):
            with self.assertRaises(ValueError):
                v.push_digest(log, TAG)

    def test_preflight_only_accepts_missing_tag(self):
        with patch.object(v, "anonymous_token", return_value="fixture"):
            with patch.object(v, "request", side_effect=HTTPError("fixture", 404, "", {}, None)):
                v.require_absent(TAG)
            with patch.object(v, "request", return_value=FixtureResponse(b"{}", D1)), self.assertRaises(ValueError):
                v.require_absent(TAG)
            with patch.object(v, "request", side_effect=HTTPError("fixture", 403, "", {}, None)), self.assertRaises(HTTPError):
                v.require_absent(TAG)

    def test_registry_raw_content_and_header_digest(self):
        raw = b'{"schemaVersion":2}'
        digest = "sha256:" + hashlib.sha256(raw).hexdigest()
        with patch.object(v, "request", return_value=FixtureResponse(raw, digest)):
            self.assertEqual(v.fetch("/manifests/x", "fixture", digest, True), {"schemaVersion": 2})
        with patch.object(v, "request", return_value=FixtureResponse(raw, D1)), self.assertRaises(ValueError):
            v.fetch("/manifests/x", "fixture", digest, True)
        with patch.object(v, "request", return_value=FixtureResponse(b"{}", digest)), self.assertRaises(ValueError):
            v.fetch("/manifests/x", "fixture", digest, True)

    def config(self, role="app", user="1000:1000"):
        return {"os": "linux", "architecture": "amd64", "config": {"User": user, "Labels": {
            "org.opencontainers.image.source": v.SOURCE,
            "org.opencontainers.image.revision": REV,
            "org.opencontainers.image.version": v.VERSION,
            v.ROLE_LABEL: role,
        }}}

    def test_image_id_and_exact_nonroot_role(self):
        manifest = {"config": {"digest": D2}}
        with patch.object(v, "anonymous_token", return_value="fixture"):
            for tested_id in (D1, D2):
                with patch.object(v, "fetch", side_effect=[manifest, manifest, self.config()]):
                    self.assertEqual(v.verify("app", REV, TAG, D1, tested_id), f"ghcr.io/{v.REPO}@{D1}")
            with patch.object(v, "fetch", side_effect=[manifest, manifest]), self.assertRaises(ValueError):
                v.verify("app", REV, TAG, D1, D3)
            for cfg in (self.config(user="0"), self.config(role="provisioner")):
                with patch.object(v, "fetch", side_effect=[manifest, manifest, cfg]), self.assertRaises(ValueError):
                    v.verify("app", REV, TAG, D1, D2)

    def test_manifest_index_exact_amd64_image(self):
        index = {"manifests": [
            {"digest": D2, "platform": {"os": "linux", "architecture": "amd64"}},
            {"digest": D1, "platform": {"os": "unknown", "architecture": "unknown"}},
        ]}
        manifest = {"config": {"digest": D3}}
        with patch.object(v, "anonymous_token", return_value="fixture"):
            for tested_id in (D1, D2, D3):
                with patch.object(v, "fetch", side_effect=[index, index, manifest, self.config()]):
                    self.assertEqual(v.verify("app", REV, TAG, D1, tested_id), f"ghcr.io/{v.REPO}@{D1}")
            index["manifests"].append({"digest": D3, "platform": {"os": "linux", "architecture": "amd64"}})
            with patch.object(v, "fetch", side_effect=[index, index]), self.assertRaises(ValueError):
                v.verify("app", REV, TAG, D1, D3)


if __name__ == "__main__":
    unittest.main()
