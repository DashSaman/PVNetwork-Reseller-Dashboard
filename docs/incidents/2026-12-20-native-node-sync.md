# Germany native-node synchronization incident — 2026-12-20

## Diagnosis

The Germany node could accept a client addition or renewal and subsequently
revert its membership or quota/expiry. Reproduction used the real X-UI binaries
with disposable PostgreSQL and SQLite databases, then fresh synthetic reseller
accounts in both Emergency locations.

Several independent causes were confirmed.

1. The previous native X-UI implementation could accept an older snapshot
   across a configuration update. A lifecycle lift also marked the node dirty
   without invalidating the cached desired fingerprint. A post-apply observation
   could release its fence before the complete membership and client quota
   were observed.
2. The two management paths were using the same node bearer token and sending
   conflicting native master-push configurations. The correct controller
   repeatedly restored the current configuration while the stale path
   reintroduced the previous expiration.
3. The ownership-filtering proxy needed compatibility with native DELETE and
   the newer compact snapshot/Protobuf representation. Filtering must still
   apply to accounting data and preserve all existing authentication rules.
4. The dashboard had a historical repair endpoint and a canonical native peer
   for the same physical node. The historical endpoint's static inbound list
   omitted newly provisioned locations. It attempted direct writes before
   authoritative native fan-out, racing the controller during renewal.

## Changes

- Native X-UI was updated to the tested development base with the explicit
  lifecycle and observation-fence regression fixes.
- The Germany peer has a scoped additional owner proof for its master-push
  token. The authorized, authenticated controller proxy injects that proof.
  The competing stale path is rejected without changing listeners or
  unrelated tokens.
- The dedicated node proxy keeps ownership filtering for compact snapshots,
  correct JSON negotiation, and the precise native DELETE path.
- The dashboard recognizes explicitly provisioned historical aliases of native
  nodes and detects linked membership using the live controller catalog.
  Historical journal keys are preserved. Detached copies remain subject to
  the existing identity checks.
- Source patches and instructions are in
  [X-UI native synchronization corrections](../patches/xui-native-sync/README.md).

The selected native base is a development snapshot, with site-specific tested
patches. Keep the existing Xray version and retain the proof guard on future
upgrades. A missing proof file with the requirement marker present must fail
closed. Provision secrets outside source control.

## Verification

The native patch regression suite passed 46 selected upstream and additional
tests. The owner guard suite passed its scope/fail-closed and native push
replay checks. Actual patched binaries passed isolated PostgreSQL/SQLite
lifecycle scenarios. Fresh backup migrations and rollback rehearsals compared
all existing values in 11 operational tables per system without differences.
The dashboard alias regression failed on the preceding adapter and passed with
the correction, and the complete 44-case node adapter suite passed. A production
build and six isolated sales-bridge smoke checks passed.

After source corrections and deployment, the first two synthetic accounts and
a second fresh pair were tested through the actual dashboard API. Both
Emergency memberships were present; new accounts had 1 GiB, expired as
requested, renewed to 2 GiB and retained both memberships and the renewed
expiration. Repeating the same successful renewal request incurred no
additional debit. Some distributed requests initially returned 202 while
propagation was incomplete; the existing journal continuation finished them.
Both fresh accounts were deleted with HTTP 200, and each returned exactly
2 GiB of unused allowance. No test usage was generated. All 72 fresh readback observations (creation, renewal,
and deletion, 12 per phase and per account) matched the expected state. The original owner
balances and historical consumption were identical before and after the
tests; reservations ended at zero.

At the final read-only comparison the Germany node had 2,149 expected
identities with 4,706 memberships across 12 populated inbounds. All matched
the controller, including the 2,114 identities on the two Emergency
locations. Missing identities, quota, expiration, enable and membership
mismatches were all zero. The guard logged 62 rate-limited rejected legacy
writes during the repair window.

The dashboard replacement preserved all 100 customer rows and 10 reseller
rows; the final synthetic cycle preserved the hashes of real customer
records, reseller settings and inbound permissions. Both X-UI services and
their existing listeners were verified. The four unrelated ownership
bridges kept their original processes. The dashboard kept its existing
loopback binding and other service/process/port checks passed.

Details of live maintenance, test account cleanup and private recovery artifacts
are retained in the operator's project memory.
