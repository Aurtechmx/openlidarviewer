# Security policy

## Reporting a vulnerability

If you discover a security vulnerability in OpenLiDARViewer, please report it
privately rather than opening a public issue. Use "Report a vulnerability" on
the repository's Security tab, or email info@aurtech.mx, with:

- a description of the issue,
- steps to reproduce it, and
- the affected version or commit.

Expect a first reply within a few days, followed by a fix or a mitigation plan
when one is needed. If a
report affects data a user already exported, the fix is published with an
erratum describing what changed and how to tell whether your own output was
affected.

Please do not file the details as a public issue or discussion.

## Verifying what you received

Pull requests merge into `main` as squash commits that GitHub creates and
signs with its web-flow key. GitHub shows a Verified badge beside each one. The
signature records that GitHub made the merge commit; the author named on it is
the pull request author. To check one locally:

```bash
curl -s https://github.com/web-flow.gpg | gpg --import
git verify-commit <sha>
```

Release assets are verified as a set rather than one file at a time. Run the
first two commands in the directory that holds the downloaded assets:

```bash
gh attestation verify SHA256SUMS \
  --repo Aurtechmx/openlidarviewer \
  --signer-workflow Aurtechmx/openlidarviewer/.github/workflows/release.yml \
  --source-ref refs/tags/vX.Y.Z \
  --source-digest <commit>
shasum -a 256 -c SHA256SUMS
```

Then run the third from a clone of the repository checked out at the release
tag, with `--dir` set to the directory that holds the downloaded assets:

```bash
git checkout vX.Y.Z
npm run release:verify -- --dir <downloaded-assets>
```

Replace `vX.Y.Z` with the release tag. `--source-digest` is optional: pass the
full commit SHA the tag points to, obtained from your own clone rather than
from the downloaded files, to pin the attestation to that commit. Keep the
`--signer-workflow` and `--source-ref` flags: without them the command
accepts an attestation from any workflow in the repository, on any ref, as
proof of provenance.

The attestation shows that `SHA256SUMS` came from the release workflow at the
tagged commit. `shasum -c` then shows that every other asset matches the digest
`SHA256SUMS` lists for it, so every asset it lists is covered.
`release:verify` walks the chain the release manifest records, from the tag to
the commit to each asset digest, and fails if any link disagrees. Run it from a
clone checked out at the release tag.

The archives and the SBOM are also attested directly, so a single archive can
be checked on its own with the same command and flags, naming the archive
instead of `SHA256SUMS`. Releases before v0.7.2 attest only the archives and
the SBOM; for those, verify an archive this way and treat `SHA256SUMS` and the
release manifest as unsigned. A published citation
keeps pointing at the bytes it was issued against only while its release tag
stays where it is.

### Release trust

A release is built only from a commit that is already on `main`. The release
workflow's first job fetches `main` and refuses to continue unless the tagged
commit is an ancestor of it. `main` is the branch
that requires a pull request, so a tag pushed on a commit that never went
through that path does not produce a release or an attestation. The publish
job also refuses to touch a release that already exists for the tag: it
creates one as a draft, never replaces assets on an existing release, and
a human publishes it.

## Local-first data handling

Scan files are read, parsed and rendered entirely in the browser, and there is no server to upload
them to. The security of
your data also depends on how and where you choose to deploy and run the app.

## Secrets and credentials

OpenLiDARViewer is a client-only static web app. It ships no server, database,
or user authentication, and the built artifact contains no secrets. The release
gate scans the tree and the archive for them, and the SBOM covers the shipped
dependency set. The only secrets are CI-only GitHub Actions secrets. They live in GitHub's encrypted secret store, are
referenced by name from workflows, are never written into the repository or the
bundle, and are rotated if exposure is suspected. Every workflow declares
least-privilege `permissions`.

Gitleaks scans the whole git history of every branch and tag, and the
checked-out files, on each pull request, each push to `main` and weekly
(`.github/workflows/secret-scan.yml`). `.gitleaks.toml` keeps the default rules
and lists the few values in this repository that those rules match and that
are not credentials.

## Dependency and code scanning

Every pull request, every push to `main` and every release tag runs
software-composition analysis (`npm audit --omit=dev --audit-level=high` over
the runtime dependencies), and the required `ci-green` check fails on a high or
critical advisory. The same audit runs weekly on a schedule, and CI verifies
the npm registry signatures of the installed packages. Static analysis (CodeQL
and SonarCloud) runs on pull requests and on `main`; CodeQL is configured
through GitHub's default setup.

Advisories and alerts are triaged. A High or Critical advisory in the shipped dependency set
is remediated before a release. Code-scanning alerts are triaged and recorded
in the repository's code-scanning alerts: each one is fixed, or dismissed with
the reason written on the alert. Lower-severity advisories and
alerts are fixed or recorded with the reason they are accepted. Dependency changes are
reviewed rather than merged automatically.

The Node tools used by the validation image (`validation/oracles/npm`) have
their own manifest and lockfile. They are never part of the shipped archive or
its SBOM, but they are kept current by Dependabot like the rest.

## Accepted risks

These are known and accepted, with the reason:

- `connect-src 'self' https:` lets the app fetch any HTTPS host, which Open from
  URL needs for COPC, EPT and 3D Tiles. Remote fetches send no credentials and
  no referrer. Scans, tiles and images opened from a URL follow no redirects.
  The first request of a survey search and the request that signs a tile link
  go to one fixed host and follow a redirect from it.
- Remote URLs to private and loopback addresses are refused by host name. A
  public name that resolves to a private address is not caught; no credentials
  are sent with such a request.
- A prepared file can use up the memory or the time of the browser tab that
  opens it, until the tab is closed.
- `frame-ancestors` is set in `_headers` and `.htaccess`, and a browser ignores
  it in a meta tag. On a host that applies neither file, the app checks its own
  framing at start-up and, framed by a page that is not on the deployer's
  allow-list, shows a notice instead of starting.

## Service worker recovery

The service worker caches only the app's own files: the content-hashed
build files and the unhashed shell (`index.html`, `browser-check.js`, the web
manifest and the icons). `/sw.js` is served without caching, so a new deploy replaces it on the next
visit. To remove it from every client, deploy a `sw.js` that deletes the
caches whose names start with `olv-shell-` and calls `self.registration.unregister()`
in its `activate` handler.

## Supported versions

Security fixes are applied to the latest version on the default branch, and there is no long-term support branch
for older releases. Older tagged releases stay published and verifiable, since
the archived assets are what a citation points at, but they do not receive
backported fixes. If you depend on a specific version for a published result,
cite that version and record the commit rather than expecting it to be
maintained.

| Version | Supported |
|---|---|
| Latest (`main`) | Yes |
| Older versions | No |
