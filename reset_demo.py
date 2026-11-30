#!/usr/bin/env python3
"""Put the four demo customers back to "not yet asked" so the demo can be run again.

Only touches the four designed-to-qualify companies created by seed_hubspot.py.

Usage:
    python3 reset_demo.py                      # asks for the key
    HUBSPOT_TOKEN=... python3 reset_demo.py    # or pass it in the environment
"""

import getpass
import os
import sys

from seed_hubspot import NAMES, call

DEMO_PICKS = NAMES[:4]


def main() -> int:
    token = os.environ.get("HUBSPOT_TOKEN")
    if not token:
        # Asked for here so the key never has to be typed on the command line. Nothing is shown while pasting.
        token = getpass.getpass("Paste your HubSpot key and press Enter (it stays hidden): ").strip()
    if not token:
        print("No key given. Nothing was changed.", file=sys.stderr)
        return 2

    status, body = call("POST", "/crm/v3/objects/companies/search", token, {
        "filterGroups": [{"filters": [
            {"propertyName": "name", "operator": "IN", "values": DEMO_PICKS},
            {"propertyName": "review_status", "operator": "HAS_PROPERTY"},
        ]}],
        "properties": ["name", "review_status"],
        "limit": 100,
    })
    if status != 200:
        print(f"Could not search companies: {status} {body.get('message')}", file=sys.stderr)
        return 1

    for company in body.get("results", []):
        props = company["properties"]
        status, patched = call("PATCH", f"/crm/v3/objects/companies/{company['id']}", token, {"properties": {
            "review_status": "none", "last_review_ask_date": "", "review_reminder_sent": "false",
        }})
        if status != 200:
            print(f"Could not reset {props['name']}: {status} {patched.get('message')}", file=sys.stderr)
            return 1
        print(f"reset {props['name']} (was {props['review_status']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
