#!/usr/bin/env python3
"""Generate Tauri v2 latest.json updater manifest from signed Pi Studio release artifacts."""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import quote


def discover_targets(root: Path) -> dict[str, Path]:
    """Find signed updater assets (*.sig -> asset) for macOS arm64/x64 and Windows x64."""
    targets: dict[str, Path] = {}
    for sig_path in sorted(root.rglob("*.sig")):
        if not sig_path.is_file():
            continue
        asset = sig_path.with_name(sig_path.name[:-4])
        if not asset.is_file() or asset.stat().st_size == 0:
            raise ValueError(f"Missing or empty updater asset for signature: {sig_path.name}")
        lower = asset.name.lower()
        if lower.endswith(".exe"):
            key = "windows-x86_64"
        elif lower.endswith(".app.tar.gz"):
            if "arm64" in lower or "aarch64" in lower:
                key = "darwin-aarch64"
            elif "x64" in lower or "x86_64" in lower:
                key = "darwin-x86_64"
            else:
                raise ValueError(f"Cannot infer macOS arch from updater asset name: {asset.name}")
        else:
            continue
        if key in targets:
            raise ValueError(f"Duplicate updater asset for platform {key}: {asset.name}")
        targets[key] = asset
    return targets


def verify_signature(asset: Path, signature: str, public_key: str) -> None:
    try:
        with tempfile.TemporaryDirectory() as tmp:
            key_path = Path(tmp) / "updater.pub"
            sig_path = Path(tmp) / "asset.minisig"
            key_path.write_bytes(base64.b64decode(public_key.strip(), validate=True))
            sig_path.write_bytes(base64.b64decode(signature, validate=True))
            subprocess.run(
                ["minisign", "-Vq", "-p", str(key_path), "-x", str(sig_path), "-m", str(asset.resolve())],
                check=True,
            )
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        raise ValueError(f"Updater signature verification failed for {asset.name}: {exc}") from exc


def build_manifest(
    tag: str,
    repo: str,
    artifacts_dir: Path,
    notes: str = "",
    pub_date: str | None = None,
    *,
    strict: bool = False,
    updater_pubkey: str | None = None,
) -> dict | None:
    version = tag[1:] if tag.startswith("v") else tag
    base_url = f"https://github.com/{repo}/releases/download/{tag}"

    targets = discover_targets(artifacts_dir)
    if strict:
        required = {"darwin-aarch64", "darwin-x86_64", "windows-x86_64"}
        missing = required - targets.keys()
        if missing:
            raise ValueError("Missing signed updater platforms: " + ", ".join(sorted(missing)))

    platforms: dict[str, dict[str, str]] = {}
    for target, asset in sorted(targets.items()):
        sig_path = asset.with_name(asset.name + ".sig")
        signature = sig_path.read_text(encoding="utf-8").strip()
        if not signature:
            raise ValueError(f"Blank updater signature: {sig_path.name}")
        if updater_pubkey:
            verify_signature(asset, signature, updater_pubkey)
        entry: dict[str, str] = {
            "signature": signature,
            "url": f"{base_url}/{quote(asset.name)}",
        }
        if target == "windows-x86_64":
            digest = hashlib.sha256()
            with asset.open("rb") as fh:
                for chunk in iter(lambda: fh.read(1 << 20), b""):
                    digest.update(chunk)
            entry["sha256"] = digest.hexdigest()
        platforms[target] = entry

    if not platforms:
        return None

    return {
        "version": version,
        "notes": notes.strip() or f"Pi Studio {tag}",
        "pub_date": pub_date or dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate Tauri v2 latest.json for Pi Studio Desktop")
    parser.add_argument("--tag", required=True)
    parser.add_argument("--repo", default="LovelyYuumi/pi-web")
    parser.add_argument("--artifacts-dir", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--notes", default="")
    parser.add_argument("--notes-file", type=Path)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--pubkey", default="")
    args = parser.parse_args()

    notes = args.notes
    if args.notes_file and args.notes_file.is_file():
        notes = args.notes_file.read_text(encoding="utf-8")

    try:
        manifest = build_manifest(
            tag=args.tag,
            repo=args.repo,
            artifacts_dir=Path(args.artifacts_dir),
            notes=notes,
            strict=args.strict,
            updater_pubkey=args.pubkey.strip() or None,
        )
    except (OSError, ValueError) as exc:
        parser.error(str(exc))

    if manifest is None:
        print("No signed updater artifacts found; skipping latest.json generation.")
        return 0

    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(manifest, indent=2) + "\n")
    print(f"Generated {out} with platforms: {', '.join(sorted(manifest['platforms']))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
