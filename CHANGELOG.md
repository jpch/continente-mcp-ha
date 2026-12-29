# Changelog

All notable changes to this repository are recorded here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.0.10] - 2026-12-29
### Changed
- The default published host port is now 8101, mapped to container port 8100. The add-on page and documentation
  show the new address. The container and ingress port remain 8100, so other add-ons continue to discover the same
  internal endpoint.
- Existing installations with a custom network mapping keep that mapping: check **Configuration → Network** and set
  the MCP host port to 8101 as needed. Update LAN agents to use `http://<home-assistant-address>:8101/mcp`.

### Fixed
- Tests: the check that sign-in child processes receive no Supervisor token now waits until every process has
  recorded its environment.

## [1.0.9] - 2026-11-30
### Changed
- Node.js 26 (current LTS) in the image and in CI, instead of Node.js 22. The image adds `libatomic1`, which
  Node.js 26 needs. `engines.node` is `>=26` and `@types/node` follows the runtime major (26.6.11).
  `continentept-mcp` 1.0.0 (unchanged pin) requires Node.js 22 or later.
- TypeScript 7.0.2 (native compiler); the emitted JavaScript is identical to TypeScript 5.9.3's. vitest 5.1.2.
  Transitive dependencies of the gateway and the smoke test refreshed within their ranges.
- CI: actions/checkout 7.0.1, docker/setup-qemu-action 4.4.0, docker/setup-buildx-action 4.4.1,
  docker/build-push-action 7.4.0, all pinned by commit SHA (build and upstream-bump workflows).
  `setup-qemu-action` runs with `cache-image: false`, so the binfmt image is never restored from the Actions cache.

## [1.0.8] - 2026-11-30
### Fixed
- The image build failed on slower machines such as a Raspberry Pi, so 1.0.7 could not be installed there. The build
  runs the tests, and one keep-alive test gave the check only 300 ms, including the start of its process, before
  abandoning it. It now waits up to 4 s, and checks that the check's own timer, not the 20 s request timeout, ends
  it. The add-on itself is unchanged from 1.0.7.

## [1.0.7] - 2026-11-30
### Changed
- `continentept-mcp` updated from 0.16.1 to 1.0.0 (reviewed), its first stable release. No tool was added or removed
  and every input schema is unchanged. The only schema change is a new error code, `product_unavailable`, in every
  output schema. The coupon tools stay hidden and refused for every token, with or without `allow_checkout`. Upstream
  changes that reach agents:
  - `add_cart_item`, and `set_cart_item_quantity` for a product not yet in the cart, refuse a product the website
    shows as unavailable with `product_unavailable` (`mutation.outcome: not_applied`) before anything is sent.
  - A `cart_change_rejected` error now carries the website's own reason as short plain text when it gives one.
  - The `basket-planner` guidance calls `grandTotal` the current cart total, since a delivery fee can still be added
    at checkout. The data is unchanged; prompts are not exposed by this add-on.
  - Playwright 1.65.1. The matching Chromium is still installed into the image at build time, so nothing is
    downloaded when the add-on starts.
- The keep-alive check's own short-lived process runs in the new read-only mode (`CONTINENTE_READ_ONLY=1`): it lists
  no tool that changes the cart or the coupons. The server process always runs with read-only mode off, so a
  `CONTINENTE_READ_ONLY` line in the saved credentials file can never hide the cart tools from agents and Cesto.
### Security
- The website's text in `cart_change_rejected` and `product_unavailable` messages reaches agents without control or
  format characters (C0/C1 controls, bidi overrides, zero-width characters).
- The image build fails unless both Chromium and its headless shell are installed and a headless launch works, and
  `PLAYWRIGHT_DOWNLOAD_HOST` points at a closed local port, so a browser is never downloaded at runtime.
- `continentept-mcp` no longer checks npm for updates on every start (`CONTINENTE_UPDATE_CHECK=0`).
### Fixed
- A refused checkout-like tool outside the reviewed contract was logged as `(allow_checkout is off)` even with the
  option on; the log now gives the real reason.

## [1.0.6] - 2026-11-21
### Added
- Session keep-alive, option `session_keepalive` (off by default). While the session is valid, one read-only
  `get_cart` after `session_keepalive_minutes` (10–45, default 15, ±20% jitter) without a signed-in Continente request
  that returned a result. It runs in the queue's new background lane, after every waiting agent call, and never signs
  in: with `unattended_sign_in` off it goes through the main `continentept-mcp` process (which then has no password);
  with it on, through a short-lived process without the password. It stops at the first `not_authenticated` and
  `session_keepalive_max_hours` (1–12, default 6) after the sign-in. A check is abandoned after 60 s.
- Option `unattended_sign_in` (default on). Off: the server process gets no password, so `continentept-mcp` never signs
  in on its own; sign-in happens only on the add-on page. Recommended off together with `session_keepalive`.
- Home Assistant persistent notification (pt-PT) as soon as the session expires, with links to the add-on page and its
  options; dismissed when the session is valid again, shown again after a Home Assistant restart while the session is
  still expired. Optional `binary_sensor.continente_mcp_session` (option `session_sensor`). The add-on now has
  `homeassistant_api: true`.
- `/health` reports `session_keepalive.enabled` and `ha_notification` (false after 3 failed notification calls in a
  row); the admin status also reports `unattended_sign_in` and the keep-alive state.
- `DOCS.md` for the add-on's Documentation tab.
### Changed
- The session counts as valid only after a tool that always makes a signed-in request (cart tools, `list_orders`,
  `list_frequently_bought_products`). A search or a cached answer no longer marks a signed-out session as valid.
### Security
- The Supervisor token is removed from the environment at start, and every child process (continentept-mcp, the
  sign-in, Xvnc, websockify, Chromium) gets an allowlisted environment (no Continente email, password or credentials
  file from the add-on's own environment).
### Fixed
- A continentept-mcp call that timed out left its process running while it was tried again; every failed attempt now
  closes its process, and a closed upstream stops retrying.

## [1.0.5] - 2026-11-21
### Changed
- `continentept-mcp` updated from 0.15.0 to 0.16.1 (reviewed). No tool was added or removed and every input and output
  schema is unchanged; only the `choose_products` description changed. The coupon tools (`list_coupons`,
  `set_cart_coupons`) stay hidden and refused for every token, with or without `allow_checkout`. Upstream fixes that
  reach the add-on:
  - The browser refuses cart and coupon writes from pages opened only to read products, orders or the cart. The cart
    tools' own requests are unaffected.
  - Chromium starts with its sandbox where the container allows it. Otherwise it starts without it and logs that once.
  - Playwright debug output never records the password or session cookies.
  - Sign-in types only into documents on the Continente login page.
  - A replaced `session.json` is detected by its contents, not its modification time.
  - A settled order read while the session was being replaced is no longer kept for the new session.
### Fixed
- The `allow_checkout` option text named continentept-mcp 0.13.0. It no longer names a version.

## [1.0.4] - 2026-11-17
### Changed
- `continentept-mcp` updated from 0.13.0 to 0.15.0 (reviewed; 0.14.0 skipped). No tool was added or removed. Output
  changes: prices and unit prices can be `per: "dose"` (detergents, per wash); promotions gain `takePay`
  (`Leve X Pague Y`, nullable); `search_products` gains the `promotion` input and the `favoritesPromoted` output;
  `list_coupons.cartSelection` can be `unknown`; the sign-in details give `npx -y continentept-mcp login --show-browser`.
- The saved Continente session is now tied to the saved account (upstream 0.15.0). A session saved by an earlier
  version is not used: sign in once on the add-on page after updating. The sign-in on the page and the server read the
  same account, so that sign-in is the one the server uses.
- Sign-in errors tell agents to ask the user to sign in on the Continente MCP add-on page, instead of the upstream
  advice to run `npx … login` or copy `session.json`, which does not apply here.
### Removed
- The one-time session hand-off from Cesto before 2.0.0 (`/share/continente-mcp/import/`). A leftover hand-off folder
  is deleted without being read.

## [1.0.3] - 2026-11-11
### Changed
- `continentept-mcp` updated from 0.12.1 to 0.13.0 (reviewed). The only change to the 15 existing tools is in the
  error envelope: `mutation.recovery.action` can now be `list_coupons` as well as `get_cart`. The reviewed snapshot
  (`server/contract/upstream-tools.json`) now holds 17 tools.
- 0.13.0 also makes the browser refuse payment, order submission and delivery-slot reservation itself (upstream
  security change).
- Dependencies: fastify 5.12.8, @types/node 22.20.5, vitest 5.1.0; CI uses actions/setup-node 7.1.0 (pinned by SHA).
### Security
- The new `list_coupons` and `set_cart_coupons` tools are never listed or called, for any token, and `allow_checkout`
  does not unlock them (`NEVER_EXPOSED_TOOL` in `server/src/policy.ts`; the contract report marks such tools). A
  refused call is logged with the agent name.
### Added
- European Portuguese translation of the add-on options (`translations/pt.yaml`).
- Dependabot for npm (`continente_mcp/server`, the smoke test) and GitHub Actions. `continentept-mcp` stays with
  `upstream-bump.yaml`.
- A Changelog section in the README.

## [1.0.2] - 2026-11-03
### Fixed
- A session handed off by Cesto was ignored when the upstream had already created an empty browser profile on first start. The add-on now counts only a saved account or a session that was once valid as its own.
- `/health` reported version 1.0.0.

## [1.0.1] - 2026-11-03
### Changed
- Home Assistant now builds the add-on locally instead of pulling a prebuilt image. Prebuilt images are only pushed to GHCR when the repository variable `PUBLISH_IMAGES` is `true` (see README).

## [1.0.0] - 2026-11-03
### Added
- First release. Runs `continentept-mcp` 0.12.1 (unchanged, from npm) behind an MCP server over streamable HTTP on port 8100 (`/mcp`) and through Home Assistant ingress.
- Per-agent tokens created and revoked on the add-on page (shown once; SHA-256 hashes in `/data/tokens.json`), token requests from other add-ons approved on the page.
- Every token may read and change the cart; checkout/payment-like tools are blocked unless `allow_checkout` is on (default off). Cart changes are logged with the agent name.
- Single serial queue in front of the Chromium MCP, with priority tokens first.
- Continente account and on-demand sign-in through noVNC on the add-on page; one-time import of an existing session handed off by Cesto.
- Daily `continentept-mcp` update workflow with a tool contract check.
