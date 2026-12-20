# Security policy

Griffin runs agents that can call real tools, so we take reports seriously.

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a vulnerability.** Report it
privately through [GitHub's private vulnerability reporting](https://github.com/paziresh24/Griffin/security/advisories/new).

Include:

- what an attacker can do, and what they need first (a member account, a messenger, network access…)
- the steps to reproduce
- the version or commit (`ghcr.io/paziresh24/griffin` image digest, or `main@<sha>`)

We aim to acknowledge a report within a few days, to keep you updated while we work on it, and to ship
a fix or mitigation as soon as the issue is confirmed. Please give us a reasonable window before
disclosing it publicly; we are happy to credit you in the advisory.

## Supported versions

Griffin ships continuously from `main`. Security fixes land on `main` and in the `latest` image; run
the install command again (or pull the image) to update. Older tagged releases do not get backports.

## What we especially want to hear about

- a caller reaching a tool it was not granted
- the model process seeing a credential it should not
- an unattended run performing an action that needs approval
- a member reaching another member's or the owner's data
- sign-in or session bypasses

## Running Griffin safely

- Put the panel behind HTTPS you control; it is not built to face the open internet unauthenticated.
- Keep the owner token private, and turn on two-step sign-in or a passkey.
- Give each agent and caller only the tools it needs. Tools that read secret values
  (`infisical_get`, `kube_secret`) return them to the model; leave them out of a caller's quota if that
  caller should never see one.
