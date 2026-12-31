# C3 private macOS signing

Freeze the reviewed commit on main and run Convene client candidates for that SHA. Record the successful run ID and desktop version. If the private publication artifact expires, rebuild the same commit. A changed main SHA requires a new candidate and review.

Restrict the `c3-macos-signing` environment to main and require review. Configure `C3_TEAM_ID`, the private package transport key, Developer ID Application P12 and password there. Keep App Store Connect credentials scoped to the notarization step.

Dispatch C3 private macOS signing with the full SHA, candidate run ID and the action followed by the exact version as confirmation. For example, `sign 0.1.18-3` checks the successful workflow, live artifact, encrypted package metadata, app identity, version and ARM64 executable before signing. It verifies the nested code, app and DMG. The default encrypted output is marked `pending-notarization` and is for private inspection only.

Only with separate Apple submission approval, choose `notarize` and confirm with the corresponding action and version. This creates a fresh signed image from the same candidate. The workflow marks it `notarized` only after acceptance, stapling, validation and Gatekeeper checks. On failure inspect the failing stage and submission status before retrying.

Retain the source SHA, candidate run ID, artifact ID, signing run and status together. Both paths keep only the encrypted delivery artifact for three days. Neither publishes the package or replaces an existing release.
