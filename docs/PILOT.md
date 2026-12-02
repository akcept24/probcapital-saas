# White-label pilot — scope and isolation boundary

## Scope

- **One accompanied white-label pilot at a time.** The pilot is an
  accompanied engagement: the ProbCapital team operates the launch
  together with the firm. It is not offered as a self-serve onboarding
  product — the wizard's checkout can create a provisioning request and
  an invoice, but a pilot launch is run by the team, not self-connected
  by the client.
- **Precondition for the pilot: two isolated prop firms** on the platform
  (the pilot firm plus one other), so that firm separation is exercised
  by real usage, not just by design.

## What this repository is — and is not

This repository (`probcapital-saas`) is only the sales landing and lead
intake for the white-label offer:

- It serves the public pages and the demo wizard under `public/`.
- It accepts leads via `POST /api/lead` and appends them to a single
  `data/leads.jsonl` — **the landing's own leads** (ProbCapital's sales
  pipeline). Each record carries the submitted fields plus the client
  IP the request arrived from. When configured (environment
  credentials present), each lead is also forwarded to the team's
  Telegram, and an auto-reply email is sent when the lead carries a
  reachable email address (a blueprint with only a Telegram handle and
  no owner email gets none). A blueprint lead stores the configuration
  the firm submitted with it (brand, program parameters, legal name,
  owner contact) as part of that lead record.
- It also keeps a lightweight page-view log (`data/views.jsonl`: path,
  referrer, user agent — no cookies, no fingerprinting).
- The wizard's checkout posts the firm's configuration to the platform
  intake at `app.probcapital.com/api/saas/requests`, which creates the
  durable request and the invoice.

**There is no multi-firm surface in this repository**: no tenants, no
firm accounts, no firm operational or trading data, no access control
between firms. What it stores is the landing's own lead submissions
(including the blueprint configurations firms send with them) and the
page-view log above — nothing is stored or served on behalf of a
connected firm.

## Isolation boundary — stated honestly

Firm isolation (separation of one prop firm's data, users and access
from another's) lives **in the platform** — `probcapital-app`, its
`/api/saas/requests` intake and the firm model behind it. It **cannot be
proven from this repository**, and this document does not claim
otherwise.

What this repository guarantees is only the negative space: it holds no
firm accounts and serves nothing firm-specific, so the landing itself
cannot leak one connected firm's data to another. (Lead submissions are
ProbCapital's own sales records; a firm can see only what it submitted
itself, through its own copies.)

Before the pilot starts, firm isolation must be verified against the
platform code (probcapital-app) as its own checklist item — tenant
scoping on every firm-scoped query and route, and cross-firm access
attempts rejected — in the platform's own review wave, not here.
