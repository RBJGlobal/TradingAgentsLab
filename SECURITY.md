# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub's private vulnerability reporting:

https://github.com/RBJGlobal/TradingAgentsLab/security/advisories/new

Do not open a public issue, pull request or discussion for a security problem.

A useful report says which version of Trading Agents Lab you tested (Help, About), what you did, what happened, and what you expected. Steps to reproduce help most. Please do not include real API keys, tokens or personal data; a placeholder is enough.

We will acknowledge the report, keep you informed while we investigate, and credit you in the release notes when the fix ships if you would like that.

## Supported versions

Only the latest release receives security fixes. The app checks for updates on launch unless automatic updates are turned off; Settings, Updates checks on demand.

## Scope

In scope: the desktop app and its bundled local engine in this repository.

Out of scope: problems in the third-party services you connect with your own keys (LLM providers, market data sources, Telegram, webhook receivers), and attacks that need an attacker who already controls your user account on your Mac.
