# Lilyco resource sign-in

With `LILYCO_STUDIO_SSO=1`, the [account center](https://lilyco42.top/#/resources)
uses Studio as the password/email and browser session authority. The old Moji
account page redirects there. Each client keeps its existing PKCE flow. The
Moji issuer starts a separate PKCE flow with a ten-minute host-only cookie,
redeems the one-time Studio code server-side, and looks up the existing
D1/R2 mapping by owner ID. It issues a short-lived downstream grant under
the existing UUID. Neither user IDs from forms nor matching email addresses
can join accounts. Existing legacy community profiles require confirmation.

Release Studio with the fixed issuer callback first. Publish each application's
logout helper (music under /app/, the other two at the root). Then enable the
issuer bridge. Verify all three callbacks and app-local session revocation.
Set `LILYCO_STUDIO_SSO=0` to roll back the issuer without changing storage.
Browser logout is scoped to this browser; other devices are not revoked.

Passwords, email codes, subscription tokens and email addresses are absent from
the account records. R2 stores digests of session and authorization tokens.
Applications send a fresh state and S256 challenge for each sign-in. The
issuer controls callback addresses and guards authorization code exchange with an
atomic create-only R2 claim. The callback still needs to match its local state and
its authenticated local profile, if present.

Production selects R2 explicitly with LILYCO_STORE=r2. Keep the private
WISHES binding and the resource-account/v1/ prefix stable. The health check
creates a small marker on first use. Session and grant expiry is enforced on
read. Background cleanup only touches the temp/ prefix. Never change stores
on transient errors. Before moving an established deployment, migrate and
verify subject and community mappings. Roll back to a compatible R2 release
or disable sign-in while preserving the objects.

Run `node scripts/test-lilyco-issuer.mjs` for the Cloudflare runtime and D1
checks. Run `node scripts/test-lilyco-account.mjs` to check that Moji links an
old profile only when its existing session authorizes the link.

Moji and Cutout resolve each issuer UUID to the same existing community profile
through the Moji account API. The independent community
PostgreSQL runtime role only uses its existing tables. An existing signed-in
profile can be linked explicitly, otherwise a new profile is created. The
conditional R2 mapping prevents two accounts from claiming the same legacy profile.

Deploy the issuer and Moji through their normal Pages build. After Cutout's
resource account integration reaches its main branch, run the
`Deploy Cutout Pages` workflow on the Moji main branch. Its credentials stay in
the repository that already manages Cloudflare Pages.

For new sites, see the [standalone account kit](../account-kit/README.md) for shared profiles, session revocation, OpenAPI and verified legacy mappings.
