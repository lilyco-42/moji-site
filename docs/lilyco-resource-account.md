# Lilyco resource sign-in

The public account page is [Lilyco Account](https://moji.lilyco42.top/lilyco-account.html).
Cloudflare Pages runs the authorization endpoints. The existing Lilyco service
verifies passwords and delivers email codes through Resend. The authorization
service resolves a successful proof to the existing account ID and assigns it a
stable UUID in D1.

Passwords, email codes, subscription tokens and email addresses are absent from
the account tables. D1 stores digests of session and authorization tokens.
Applications send a fresh state and S256 challenge for each sign-in. The
issuer controls callback addresses and guards authorization code exchange with an
atomic D1 transaction. The callback still needs to match its local state and
its authenticated local profile, if present.

Pages provisions the four issuer tables through the existing D1 binding.
Creation is additive and idempotent. Check `GET /api/lilyco/health` for D1
readiness. Roll back the Pages deployment if necessary and keep the issuer tables
to retain account UUIDs.

Run `node scripts/test-lilyco-issuer.mjs` for the Cloudflare runtime and D1
checks. Run `node scripts/test-lilyco-account.mjs` to check that Moji links an
old profile only when its existing session authorizes the link.

Moji and Cutout resolve each issuer UUID to the same existing community profile
using `lilyco_resource_community_links` in D1. The independent community
PostgreSQL runtime role only uses its existing tables. An existing signed-in
profile can be linked explicitly, otherwise a new profile is created. The
unique D1 mapping prevents two accounts from claiming the same legacy profile.

Deploy the issuer and Moji through their normal Pages build. After Cutout's
resource account integration reaches its main branch, run the
`Deploy Cutout Pages` workflow on the Moji main branch. Its credentials stay in
the repository that already manages Cloudflare Pages.
