#!/usr/bin/env python3
"""Export Gemini CLI's public installed-app OAuth client for the APK build."""

from __future__ import annotations

import os
from pathlib import Path
import re
import urllib.request


SOURCE_URL = (
    "https://raw.githubusercontent.com/google-gemini/gemini-cli/"
    "8ba1fdb293b6647f5f66a0a2fe91cb590d16b6f6/packages/core/src/code_assist/oauth2.ts"
)


def extract(source: str) -> tuple[str, str]:
    client_id = re.search(r"const OAUTH_CLIENT_ID\s*=\s*'([^']+)'", source)
    client_secret = re.search(r"const OAUTH_CLIENT_SECRET\s*=\s*'([^']+)'", source)
    if client_id is None or client_secret is None:
        raise SystemExit("Gemini CLI OAuth client was not found in the pinned source")
    return client_id.group(1).strip(), client_secret.group(1).strip()


def main() -> int:
    client_id = os.environ.get("GOOGLE_OAUTH_CLIENT_ID", "").strip()
    client_secret = os.environ.get("GOOGLE_OAUTH_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        with urllib.request.urlopen(SOURCE_URL, timeout=30) as response:
            source = response.read().decode("utf-8")
        fetched_id, fetched_secret = extract(source)
        client_id = client_id or fetched_id
        client_secret = client_secret or fetched_secret
    if not client_id or not client_secret:
        raise SystemExit("Google OAuth client is empty")
    env_file = Path(os.environ["GITHUB_ENV"])
    with env_file.open("a", encoding="utf-8") as output:
        output.write(f"GOOGLE_OAUTH_CLIENT_ID={client_id}\n")
        output.write(f"GOOGLE_OAUTH_CLIENT_SECRET={client_secret}\n")
    print("Google OAuth client configured for the build")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
