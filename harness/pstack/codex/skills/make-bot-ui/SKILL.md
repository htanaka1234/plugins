---
name: make-bot-ui
description: >-
  Use when building a custom UI (page, dashboard, buttons) that should wake a
  Grok Bot over a webhook, when the user must provide a webhook sender key, or
  when exposing that UI on Tailscale.
---
# How to make a bot UI

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

This upstream workflow depends on Cursor Automations, webhooks, and a sender key. The Codex adapter has no replacement for these services. Stop before provisioning a routine, requesting a secret, or exposing a local server.
