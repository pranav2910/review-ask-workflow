#!/usr/bin/env python3
"""Put the demo back to its starting state so it can be run again.

Only touches eight companies created by seed_hubspot.py: the four designed-to-qualify
customers go back to "not yet asked", and the four with history get their history back
(one reviewed, one clicked, one asked 7 days ago and due a reminder, one asked 2 days ago).

Usage:
    python3 reset_demo.py                      # asks for the key
    HUBSPOT_TOKEN=... python3 reset_demo.py    # or pass it in the environment
"""

import getpass
import os
import sys
from datetime import date, timedelta

from seed_hubspot import NAMES, call

def start_state(today: date) -> dict:
    """name -> the review fields that company starts the demo with. Mirrors seed_hubspot.py."""
    ago = lambda days: (today - timedelta(days=days)).isoformat()
    fresh = {"review_status": "none", "last_review_ask_date": "", "review_reminder_sent": "false"}
    state = {name: dict(fresh) for name in NAMES[:4]}
    state[NAMES[8]] = {"review_status": "reviewed", "last_review_ask_date": ago(40), "review_reminder_sent": "false"}
    state[NAMES[9]] = {"review_status": "clicked", "last_review_ask_date": ago(9), "review_reminder_sent": "false"}
    state[NAMES[10]] = {"review_status": "asked", "last_review_ask_date": ago(7), "review_reminder_sent": "false"}
    state[NAMES[11]] = {"review_status": "asked", "last_review_ask_date": ago(2), "review_reminder_sent": "false"}
    return state


def main() -> int:
    token = os.environ.get("HUBSPOT_TOKEN")
    if not token:
        # Asked for here so the key never has to be typed on the command line. Nothing is shown while pasting.
        token = getpass.getpass("Paste your HubSpot key and press Enter (it stays hidden): ").strip()
    if not token:
        print("No key given. Nothing was changed.", file=sys.stderr)
        return 2

    state = start_state(date.today())
    status, body = call("POST", "/crm/v3/objects/companies/search", token, {
        "filterGroups": [{"filters": [
            {"propertyName": "name", "operator": "IN", "values": list(state)},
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
        status, patched = call("PATCH", f"/crm/v3/objects/companies/{company['id']}", token, {"properties": state[props["name"]]})
        if status != 200:
            print(f"Could not reset {props['name']}: {status} {patched.get('message')}", file=sys.stderr)
            return 1
        print(f"reset {props['name']}: {props['review_status']} -> {state[props['name']]['review_status']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
