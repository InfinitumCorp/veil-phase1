"""HRVST usage in the Apple app: what may be sent, and where.

The app follows HRVST's official collector. VEIL's own limits are checked here
from the source so a later edit cannot quietly widen them: no address, host,
title or typed text in an event, no HRVST host baked into the app, and the
request goes through the Tor-only poster.
"""
import json
import plistlib
import re

TRACK = re.compile(r"usage\.track\((.*)\)\s*$")
FORBIDDEN = ("url", "host", "title", "prompt", "text", "query", "address", "circuit")


def _src(root, rel):
    return (root / "apps/apple" / rel).read_text(encoding="utf-8")


def test_events_carry_no_addresses_or_typed_text(root):
    calls = []
    for line in _src(root, "Veil/BrowserModel.swift").splitlines():
        match = TRACK.search(line.strip())
        if match:
            calls.append(match.group(1))
    assert len(calls) >= 10, calls
    for call in calls:
        name = re.match(r'(?:[^"]*\?\s*)?"([a-z_]+)"', call)
        assert name, call
        lowered = call.lower()
        # The event name may say what happened; the arguments may not carry page or typed data.
        args = lowered.split(",", 1)[1] if "," in lowered else ""
        for word in FORBIDDEN:
            assert word not in args, f"{word} in usage.track({call})"


def test_no_hrvst_host_is_built_in(root):
    registry = json.loads(_src(root, "Veil/Resources/registry.json"))
    assert "endpoint" not in registry.get("hrvst", {}), "no production HRVST host is known in this repository"
    for rel in ("Veil/HRVSTUsage.swift", "VeilLogic/Sources/VeilLogic/HRVSTUsageCore.swift"):
        assert not re.search(r"https://(?!<)[a-z0-9.-]*hrvst", _src(root, rel)), rel


def test_requests_only_use_the_tor_poster(root):
    model = _src(root, "Veil/BrowserModel.swift")
    assert "poster: usagePoster ?? (fetcher as? any JSONPosting) ?? proxied" in model
    usage = _src(root, "Veil/HRVSTUsage.swift")
    assert "URLSession" not in usage, "HRVST must not open its own session; ProxiedFormPoster goes over Tor"
    tor = _src(root, "Veil/TorClient.swift")
    assert "final class ProxiedFormPoster: FormPosting, JSONPosting" in tor


def test_new_identity_forgets_before_signing_out(root):
    model = _src(root, "Veil/BrowserModel.swift")
    body = model.split("func newIdentity() {", 1)[1]
    assert body.index("usage.forget()") < body.index("cumulus.forget()")


def test_privacy_manifest_declares_product_interaction(root):
    manifest = plistlib.loads((root / "apps/apple/Veil/PrivacyInfo.xcprivacy").read_bytes())
    assert manifest["NSPrivacyTracking"] is False
    kinds = {entry["NSPrivacyCollectedDataType"]: entry for entry in manifest["NSPrivacyCollectedDataTypes"]}
    entry = kinds["NSPrivacyCollectedDataTypeProductInteraction"]
    assert entry["NSPrivacyCollectedDataTypeLinked"] is True
    assert entry["NSPrivacyCollectedDataTypeTracking"] is False
    assert entry["NSPrivacyCollectedDataTypePurposes"] == ["NSPrivacyCollectedDataTypePurposeAnalytics"]


def _words(text, start):
    block = text.split(start, 1)[1].split("]", 1)[0]
    return re.findall(r'"([a-z]+)"', block)


def test_blocked_words_match_the_official_collector(root):
    collector = (root / "infinitum-common/static/hrvst-usage.js").read_text(encoding="utf-8")
    swift = _src(root, "VeilLogic/Sources/VeilLogic/HRVSTUsageCore.swift")
    expected = _words(collector, "const BLOCKED_WORDS = [")
    assert len(expected) > 30
    assert _words(swift, "static let blockedWords: [String] = [") == expected
    # The collector also blocks words of four letters or more anywhere in a key; so must the app.
    assert "BLOCKED_WORDS.filter((w) => w.length >= 4)" in collector
    assert "blockedWords.filter { $0.count >= 4 }" in swift
    assert "blockedInside.contains { key.contains($0) }" in swift
