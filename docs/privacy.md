# Privacy Policy — YearGuard

_Last updated: 2027-01-02_

YearGuard is an open-source GitHub App and GitHub Action maintained at [github.com/ruslanlap/yearguard](https://github.com/ruslanlap/yearguard). This policy describes how the hosted YearGuard GitHub App handles data.

## Data We Collect

To operate automated copyright year updates, the hosted GitHub App stores minimal operational metadata in PostgreSQL:

- **Installation metadata:** GitHub App installation ID, account ID, login, account type (`User` or `Organization`), repository selection mode, plan tier, and installation status timestamps.
- **Repository metadata:** Repository ID, owner, name, full name, default branch, visibility (`is_private`), fork/archived flags, last checked year, last updated year, scan status, and created/updated Pull Request number and URL.
- **Webhook delivery IDs:** Delivery UUID and event name stored solely for idempotency and automatically pruned after 7 days.

## Data We Do Not Store

- **Repository source code and file contents** are fetched transiently into memory only to inspect copyright lines and compute updated diffs. File contents are **never** written to disk, stored in our database, or shared with third-party AI/analytics services.
- **GitHub tokens** are generated short-lived per installation and kept only in ephemeral process memory.

## Minimal GitHub Permissions

YearGuard requests only:
- `Contents`: Read & write (read candidate license/README files and push update commits)
- `Pull requests`: Read & write (open/update Pull Requests when configured in `pr` or `auto` mode)
- `Metadata`: Read-only (repository list and webhook events)

## Retention & Deletion

- Uninstalling the GitHub App immediately marks the installation as uninstalled and deactivates all associated repository records.
- Webhook delivery logs are deleted automatically after 7 days.
- To request permanent removal of all metadata associated with your account or organization, open an issue at [github.com/ruslanlap/yearguard/issues](https://github.com/ruslanlap/yearguard/issues).

## Self-Hosting & GitHub Action

When using the YearGuard GitHub Action (`uses: ruslanlap/yearguard@v1`) or self-hosting the GitHub App, **zero data** is sent to the YearGuard maintainers.
