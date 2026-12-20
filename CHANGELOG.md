# Changelog

Notable changes to Griffin. Griffin ships continuously from `main` (the installer and the
`ghcr.io/paziresh24/griffin:latest` image follow it); tagged releases are listed on
[GitHub Releases](https://github.com/paziresh24/Griffin/releases).

## Unreleased

- **Website and README:** a new landing page in English and Persian with real screenshots of the
  product, built as static HTML (no client-side framework). The README was reorganised around a
  quick start, features, documentation and a plain-words license section.
- **Community files:** clearer contributing guide, security policy, issue and pull request templates.
- **Onboarding:** a new first-run setup that tests each step as it is saved (#5).
- **Installer:** `install.sh` runs under any POSIX `sh` (#7).
- **Fixes:** undefined names that crashed some screens, and a CI lint that catches them (#6, #8).

## 2026-12-06: license change

- Griffin moved from MIT to the **Elastic License 2.0** (#1). You may still use, change and self-host it
  for free, for yourself or your organization; offering it to third parties as a hosted or managed
  service is not allowed. Releases published before this change stay MIT for those who received them.

## v0.1.0 (2026-10-08)

- First public release: a self-hosted platform for a small team of AI agents, with a web UI, Telegram
  and Bale messengers, scheduled jobs, MCP, a credential broker and one-tap approvals.
