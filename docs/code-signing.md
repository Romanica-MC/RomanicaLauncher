# Code signing (owner decision — steps only)

Status: **no signing yet.** Windows installers are unsigned, so SmartScreen
shows "Windows protected your PC" on first run; macOS DMGs are likewise
unnotarised. This page records the options and the steps to wire one up.
Picking and paying for an option is the owner's call; nothing here is
decided, and no prices are quoted (check current pricing when ordering).

## Options

### A. Azure Trusted Signing (cheapest current route)

Microsoft's managed signing service. Signing happens in the cloud — no
certificate file or hardware token to guard.

1. **Owner:** create an Azure account/subscription (or use an existing one).
2. **Owner:** create a Trusted Signing account and a certificate profile.
3. **Owner:** complete identity validation for the profile (Microsoft
   reviews the legal entity/individual; allow days, not minutes).
4. **Owner:** grant the build identity the Trusted Signing Certificate
   Signer role on the certificate profile.
5. Wire `AzureSignTool` (or a `signtool`-compatible custom sign script for
   electron-builder's `win` target) with the account endpoint, certificate
   profile name and metadata, then timestamp every signature (RFC 3161).
6. Verify each artefact after signing (`Get-AuthenticodeSignature` /
   `sigcheck`) before it joins a release.

### B. OV/EV certificate from a public CA

1. **Owner:** buy a code-signing certificate (EV gives SmartScreen
   reputation immediately; OV builds it up over downloads).
2. EV certificates ship on a hardware token — the signer must be physically
   present or the token attached to the build machine, which fights CI.
3. Store the certificate as a CI secret (never in git), sign with
   `signtool` from electron-builder's `win` config, timestamp, verify as
   above.

### macOS (separate decision)

Developer ID Application certificate + `notarytool` notarisation, under
the owner's Apple Developer account. Independent of the Windows choice.

## Wiring it into releases (once a service exists)

GitHub Actions are currently off (owner decision, 2026-10-30), so this
waits until Actions return or a signing machine exists. When it does:

1. Restore the release workflow (`v*` tag → build win/mac/linux).
2. Add the signing step between build and publish; signing credentials
   live only in CI secrets under the owner's control.
3. Attach SHA-256 checksum files and `latest.yml` (electron-updater feed)
   to the GitHub release alongside the installers (issue #2, Builds and
   releases).

The agent wires the workflow up once a certificate or service exists;
until then unsigned installers are the known, accepted state.
