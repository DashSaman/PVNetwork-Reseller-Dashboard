# X-UI native synchronization corrections

Base: upstream `MHSanaei/3x-ui` revision
`f17240eba7f79551bd4e1efd4d5a2a52ca21cc46` (development snapshot).
These are source patches for the separately managed X-UI service. The dashboard
does not replace Xray, import an upstream database, or open any additional port.

- `native-f17240eb-pvnt1.patch`: invalidates stale desired configuration
  fingerprints after lifecycle lifts and refuses to release the post-apply
  observation fence until the expected membership and per-client quota have
  been observed. Includes tests for missing membership, stale quota, and
  skipped repush.
- `native-f17240eb-owner-guard.patch`: optional per-token proof for native
  mutating requests on a node. Read-only calls and unrelated tokens retain
  their normal authorization. The deployed peer includes both native patches.
- `ownership-bridge-compatibility.patch`: deployment template for the
  existing ownership-filtering proxy. The original shared proxy must be
  preserved. Apply to a dedicated copy, and set
  `PVN_NODE_OWNER_PROOF_FILE` to an administrator-owned 0600 proof file.
  It supports native DELETE, JSON responses for filtered APIs, compact
  ownership-filtered snapshots, and attaches the owner proof only to the
  authenticated master-push path. This template parameterizes the site-specific
  proof path used by the deployed version.

## Rebuilding and deployment

Check out the exact base revision and apply the required patches in order.
Keep the upstream frontend dependency lock and the existing Xray version.
Before changing any active binary, build and test in a disposable environment
with a PostgreSQL controller and a SQLite peer, a legacy peer, and a competing
writer. Back up the current binary and the actual production database. Rehearse
migration and rollback against the backup copies, verify every operational
table and retain the live database during any binary rollback.

For the owner guard, generate a random high-entropy proof value privately.
On the destination peer provision
`/etc/x-ui/pvnt-native-owner-token-<id>.required` and
`/etc/x-ui/pvnt-native-owner-token-<id>.proof` using restrictive permissions.
Provision the same proof at the dedicated authenticated controller bridge.
Install bridge-side proof injection and verify it before activating the
peer guard. Do not copy proof values, credentials, or client exports into
version control. Keep the existing listener and service configuration.
Verify that stale writers receive HTTP 403 while the authorized controller
still completes native pushes. A future upgrade must retain equivalent
protection unless the duplicate owner has actually been removed.

The dashboard accepts `nativeAliasNodeId` on a historical repair endpoint
that has been independently proven to refer to the same native node as a
canonical `nativeNodeId` entry. This retains historical journal keys while
using the current controller catalog to avoid racing native fan-out, including
newly added inbound IDs. A genuine detached copy is still reconciled via the
existing identity checks. Do not mark unrelated endpoints as aliases.
