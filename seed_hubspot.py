#!/usr/bin/env python3
"""Seed a HubSpot TEST account with made-up customers for the review-ask demo.

Every company here is fictional. Contact emails are plus-addresses of your own
inbox (you+acme@gmail.com), so no email from this demo can reach a real person.

Usage:
    python3 seed_hubspot.py --dry-run                 # print the records, call nothing
    HUBSPOT_TOKEN=... DEMO_EMAIL=you@gmail.com python3 seed_hubspot.py

HUBSPOT_TOKEN is a private app token from a HubSpot developer test account with
the scopes crm.objects.companies.read/write and crm.schemas.companies.write.
Uses only the Python standard library.
"""

import argparse
import json
import os
import random
import sys
import urllib.error
import urllib.request
from datetime import date, timedelta

API = "https://api.hubapi.com"
GROUP = "review_program"

PROPERTIES = [
    {"name": "renewal_date", "label": "Renewal date", "type": "date", "fieldType": "date"},
    {"name": "usage_score", "label": "Usage score (0-100)", "type": "number", "fieldType": "number"},
    {"name": "last_ticket_csat", "label": "Last ticket CSAT (1-5)", "type": "number", "fieldType": "number"},
    {"name": "last_ticket_closed_date", "label": "Last ticket closed date", "type": "date", "fieldType": "date"},
    {"name": "open_tickets", "label": "Open tickets", "type": "number", "fieldType": "number"},
    {
        "name": "review_status", "label": "Review status", "type": "enumeration", "fieldType": "select",
        "options": [
            {"label": "None", "value": "none", "displayOrder": 0},
            {"label": "Pending approval", "value": "pending", "displayOrder": 1},
            {"label": "Skipped by reviewer", "value": "skipped", "displayOrder": 2},
            {"label": "Asked", "value": "asked", "displayOrder": 3},
            {"label": "Clicked", "value": "clicked", "displayOrder": 4},
            {"label": "Reviewed", "value": "reviewed", "displayOrder": 5},
        ],
    },
    {"name": "last_review_ask_date", "label": "Last review ask date", "type": "date", "fieldType": "date"},
    {
        "name": "review_reminder_sent", "label": "Review reminder sent", "type": "enumeration", "fieldType": "booleancheckbox",
        "options": [
            {"label": "Yes", "value": "true", "displayOrder": 0},
            {"label": "No", "value": "false", "displayOrder": 1},
        ],
    },
    {"name": "review_contact_email", "label": "Review contact email", "type": "string", "fieldType": "text"},
    {"name": "review_contact_first_name", "label": "Review contact first name", "type": "string", "fieldType": "text"},
]

NAMES = [
    "Northwind Freight", "Bluepeak Credit Union", "Harborline Insurance", "Cedar Ridge Health", "Lumen Payroll",
    "Atlas Robotics", "Fernhill Foods", "Quarry Bank", "Tidewater Logistics", "Maple Street Media",
    "Ironbridge Energy", "Saffron Retail Group", "Kestrel Aerospace", "Pinecrest Schools", "Marlow Biotech",
    "Granite Mutual", "Driftwood Travel", "Orchard Telecom", "Summit Legal Partners", "Copperfield Hotels",
    "Redwood Analytics", "Baywater Utilities", "Juniper Pharma", "Stonegate Realty", "Larkspur Software",
    "Meridian Staffing", "Foxglove Apparel", "Halcyon Gaming", "Brightwater Clinics", "Timberline Outdoor",
    "Anchor Point Shipping", "Violet Hill Studios", "Crestview Capital", "Sable River Mining", "Wren and Co Accounting",
    "Polar Star Airlines", "Emberly Coffee", "Garnet Security Services", "Oakhaven Housing", "Silverline Transit",
]
FIRST_NAMES = ["Maya", "Jordan", "Priya", "Sam", "Elena", "Marcus", "Aisha", "Tom", "Wei", "Nadia"]


def iso(days_ago: int, today: date) -> str:
    return (today - timedelta(days=days_ago)).isoformat()


def build_companies(demo_email: str, today: date) -> list[dict]:
    """40 fictional customers. The first 8 are hand-made cases that prove each rule."""
    local, _, domain = demo_email.partition("@")
    rng = random.Random(2910)  # fixed seed so every run gives the same data

    def company(i, name, **over):
        slug = "".join(c for c in name.lower() if c.isalnum())[:14]
        props = {
            "name": name,
            "domain": f"{slug}.example.com",
            "review_contact_email": f"{local}+{slug}@{domain}",
            "review_contact_first_name": FIRST_NAMES[i % len(FIRST_NAMES)],
            "renewal_date": iso(rng.randint(60, 330), today),
            "usage_score": rng.randint(20, 95),
            "last_ticket_csat": rng.randint(1, 5),
            "last_ticket_closed_date": iso(rng.randint(15, 120), today),
            "open_tickets": 0,
            "review_status": "none",
            "review_reminder_sent": "false",
        }
        props.update(over)
        return props

    cases = [
        # Should be picked
        company(0, NAMES[0], renewal_date=iso(12, today), usage_score=86),
        company(1, NAMES[1], renewal_date=iso(3, today), usage_score=91),
        company(2, NAMES[2], last_ticket_closed_date=iso(2, today), last_ticket_csat=5, usage_score=78),
        company(3, NAMES[3], renewal_date=iso(25, today), usage_score=74),
        # Should be skipped, one rule each
        company(4, NAMES[4], renewal_date=iso(5, today), usage_score=88, open_tickets=1),           # open ticket
        company(5, NAMES[5], renewal_date=iso(8, today), usage_score=90, last_review_ask_date=iso(30, today)),  # asked 30 days ago
        company(6, NAMES[6], renewal_date=iso(10, today), usage_score=45),                          # low usage
        company(7, NAMES[7], last_ticket_closed_date=iso(1, today), last_ticket_csat=2, usage_score=85),  # bad ticket
    ]
    rest = [company(i, NAMES[i]) for i in range(8, len(NAMES))]
    # A few with history so the weekly report has numbers on day one.
    rest[0].update(review_status="reviewed", last_review_ask_date=iso(40, today))
    rest[1].update(review_status="clicked", last_review_ask_date=iso(9, today))
    rest[2].update(review_status="asked", last_review_ask_date=iso(7, today))   # due a reminder
    rest[3].update(review_status="asked", last_review_ask_date=iso(2, today))   # too soon for a reminder
    return cases + rest


def call(method: str, path: str, token: str, body=None):
    req = urllib.request.Request(
        API + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as err:
        raw = err.read().decode(errors="replace")
        try:
            return err.code, json.loads(raw)
        except json.JSONDecodeError:
            return err.code, {"message": raw}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="print the records and exit without calling HubSpot")
    args = parser.parse_args()

    demo_email = os.environ.get("DEMO_EMAIL", "you@example.com")
    if "@" not in demo_email:
        print("DEMO_EMAIL must be an email address you own, for example you@gmail.com", file=sys.stderr)
        return 2
    companies = build_companies(demo_email, date.today())

    if args.dry_run:
        print(json.dumps(companies, indent=2))
        print(f"\n{len(companies)} companies (dry run, nothing sent to HubSpot)", file=sys.stderr)
        return 0

    token = os.environ.get("HUBSPOT_TOKEN")
    if not token:
        print("Set HUBSPOT_TOKEN to a private app token from a HubSpot TEST account.", file=sys.stderr)
        return 2
    if demo_email == "you@example.com":
        print("Set DEMO_EMAIL to your own inbox so review emails come to you.", file=sys.stderr)
        return 2

    status, body = call("POST", "/crm/v3/properties/companies/groups", token, {"name": GROUP, "label": "Review program"})
    if status not in (200, 201, 409):
        print(f"Could not create property group: {status} {body.get('message')}", file=sys.stderr)
        return 1

    for prop in PROPERTIES:
        status, body = call("POST", "/crm/v3/properties/companies", token, {**prop, "groupName": GROUP})
        if status in (200, 201):
            print(f"created property {prop['name']}")
        elif status == 409:
            print(f"property {prop['name']} already exists")
        else:
            print(f"Could not create property {prop['name']}: {status} {body.get('message')}", file=sys.stderr)
            return 1

    status, body = call("POST", "/crm/v3/objects/companies/batch/create", token,
                        {"inputs": [{"properties": c} for c in companies]})
    if status not in (200, 201):
        print(f"Could not create companies: {status} {body.get('message')}", file=sys.stderr)
        return 1
    print(f"created {len(body.get('results', []))} companies")
    return 0


if __name__ == "__main__":
    sys.exit(main())
