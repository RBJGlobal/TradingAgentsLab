# Contributing to TradingAgentsLab

Thanks for your interest in contributing. This document explains the rules
of the road for getting changes into the project.

## Licensing of Contributions

TradingAgentsLab is dual-natured:

- The **upstream** TradingAgents code (originally by Tauric Research) is
  licensed under the **Apache License 2.0**. See `LICENSE-APACHE`.
- All **new code and modifications** in this repository are licensed under the
  **GNU Affero General Public License v3.0 (AGPL-3.0)**. See `LICENSE`.

When you submit a contribution, you agree that your contribution will be
licensed under AGPL-3.0 (or under Apache 2.0 if the change is to a file that
remains part of the upstream-derived portion).

## Contributor License Agreement (CLA)

Before any pull request can be merged, the contributor (you) must sign the
project's Contributor License Agreement. The CLA is in `CLA.md`.

The CLA accomplishes two things:
1. Confirms that you have the right to contribute the code (you wrote it,
   or you have permission from the rights holder).
2. Grants the Project Maintainer (RBJ Global LLC) a copyright license to
   use, modify, and redistribute your contribution, including the right to **dual-license**
   the project in the future (e.g., to offer commercial licenses alongside
   AGPL-3.0).

You retain copyright to your contributions. The CLA is a license, not an
assignment.

### How to sign

A CLA check runs on every pull request. If a commit author has not yet
signed, it posts a comment with a link to `CLA.md`, and the pull request
cannot be merged until every commit author has signed.

1. Read `CLA.md` in full.
2. Post this sentence as a new comment on the pull request, on its own and
   exactly as written:

   ```
   I have read and agree to the Trading Agents Lab Contributor License Agreement (CLA.md) version 1.1.
   ```

Your GitHub account is recorded as your signature, with the date, on this
repository's `cla-signatures` branch. You sign once per repository; later
pull requests pass on their own. The check matches commits to GitHub
accounts by commit email, so make sure the email on your commits is one of
your GitHub account's addresses. If the check does not update, comment
`recheck`.

## Pull Request Process

1. Fork the repository and create a feature branch off `main`.
2. Make your change. Keep PRs focused: one logical change per PR.
3. If you modified a file that originated upstream from TradingAgents,
   add or update a notice at the top of that file indicating it was
   modified (Apache License 2.0 Section 4(b) requirement).
4. Run any existing tests and add new ones for new behavior.
5. Open a PR against `main`. If the CLA check asks you to sign, follow
   the steps in "How to sign" above.

## Reporting Issues

Open a GitHub Issue. Include:
- What you expected to happen
- What actually happened
- Reproduction steps
- Environment details (OS, Python version, LLM provider)

## Code of Conduct

Be respectful, be constructive. Disagreement is fine; personal attacks
are not. Maintainers reserve the right to remove comments and block users
who violate this norm.
