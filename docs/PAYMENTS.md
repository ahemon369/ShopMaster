# ShopMaster subscription payments — Bangladesh gateways (Phase 12)

## The never-fake rule

A subscription becomes `ACTIVE` (or changes plan) **only** after
server-side verification with the gateway, or an explicit Super Admin
manual payment recording (`manual=true`, audited). Browser callbacks,
success-page hits and IPN posts alone never mark anything paid. Without
merchant credentials, `POST /billing/checkout` returns
`503 GATEWAY_NOT_CONFIGURED` and creates no payment row.

Every checkout creates a `BillingPayment` (`PENDING`, unique `tranId`)
plus a billing `Invoice`. Settlement (`BillingService.settleVerified`)
is idempotent: replaying a verified callback returns
`alreadyProcessed: true` without extending the period again. Amount or
currency mismatch, bad hash, or a non-success gateway status marks the
payment `FAILED`, writes an audit log, and does not activate.

## Environment matrix

Set these in platform secret settings (Railway/Vercel) or local `.env`
(gitignored). Never commit real merchant credentials.

| Variable                                                                                    | Purpose                                                                       |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `PUBLIC_API_URL`                                                                            | Public API origin for gateway callbacks, e.g. `https://api.example.com`       |
| `PUBLIC_WEB_URL`                                                                            | Web origin; browser callbacks redirect to `/app/billing?payment=PAID\|FAILED` |
| `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_IS_SANDBOX`                 | SSLCommerz store credentials                                                  |
| `BKASH_APP_KEY`, `BKASH_APP_SECRET`, `BKASH_USERNAME`, `BKASH_PASSWORD`, `BKASH_IS_SANDBOX` | bKash PGW tokenized checkout credentials                                      |
| `NAGAD_MERCHANT_ID`, `NAGAD_PUBLIC_KEY`, `NAGAD_PRIVATE_KEY`, `NAGAD_IS_SANDBOX`            | Nagad merchant id + RSA keys (PEM or bare base64 DER)                         |

Callback URLs to whitelist with providers (replace origin):

- SSLCommerz success/fail/IPN:
  `POST {PUBLIC_API_URL}/api/v1/billing/callbacks/sslcommerz/success|fail|ipn`
- bKash callback: `GET {PUBLIC_API_URL}/api/v1/billing/callbacks/bkash`
- Nagad callback: `GET|POST {PUBLIC_API_URL}/api/v1/billing/callbacks/nagad`

## SSLCommerz (official hosted checkout)

- Initiate: `POST https://sandbox.sslcommerz.com/gwprocess/v4/api.php`
  (live: `https://securepay.sslcommerz.com/...`) with `store_id`,
  `store_passwd`, `total_amount`, `currency=BDT`, `tran_id`, callback
  URLs and customer/product fields. Redirect to `GatewayPageURL`.
- Verify: IPN `verify_sign` hash check
  (`md5(sorted verify_key values + md5(store_passwd))`), then the
  server-side validation API
  `GET /validator/api/validationserverAPI.php?val_id=…&store_id=…&store_passwd=…&format=json&v=1`.
  Activation requires status `VALID`/`VALIDATED` and amount/currency/
  `tran_id` matching our `BillingPayment`.
- Sandbox account: register a test store at
  <https://developer.sslcommerz.com/registration/> — you receive a test
  Store ID/password; use test cards/mobile banking from their docs.
  Production requires a merchant agreement + live store credentials.

## bKash PGW (tokenized checkout)

- Base: sandbox `https://tokenized.sandbox.bka.sh/v1.2.0-beta`,
  live `https://tokenized.pay.bka.sh/v1.2.0-beta`.
- Flow: `POST /tokenized/checkout/token/grant` (username/password
  headers, `app_key`/`app_secret` body) → `POST /tokenized/checkout/create`
  (`mode=0011`, amount, `merchantInvoiceNumber` = our `tranId`,
  `callbackURL`) → redirect to `bkashURL`.
- Verify: callback carries `paymentID`+`status`; server then calls
  `POST /tokenized/checkout/execute`, and if not completed,
  `POST /tokenized/checkout/payment/status`. Activation requires
  `transactionStatus=Completed` and amount/`merchantInvoiceNumber`
  matching. `trxID` is stored as `gatewayTxnId`.
- Sandbox account: apply via <https://developer.bka.sh/> (PGW sandbox
  credentials: app key/secret + username/password + test wallet).
  Production requires a bKash merchant agreement.

## Nagad (online payment gateway)

- Base: sandbox `http://sandbox.mynagad.com:10080/remote-payment-gateway-1.0/api/dfs`,
  live `https://api.mynagad.com/api/dfs`.
- Flow: generate an RSA keypair, share the public key with Nagad during
  merchant onboarding, keep the private key in secret settings.
  `POST /check-out/initialize/{merchantId}/{orderId}` with
  `sensitiveData` = RSA-PKCS1-encrypt (Nagad public key) of
  `{merchantId, datetime, orderId, challenge}` and `signature` =
  RSA-SHA256 sign (merchant private key). Decrypt the response with the
  merchant private key to get `paymentReferenceId` + challenge, then
  `POST /check-out/complete/{paymentReferenceId}` with encrypted
  `{merchantId, orderId, currencyCode:"050", amount, challenge}` +
  signature + `merchantCallbackURL`. Redirect to `callBackUrl`.
- Verify: `GET /verify/payment/{paymentRefId}` server-side; activation
  requires `status=Success` and amount/`orderId` matching.
- Sandbox account: Nagad merchant onboarding provides sandbox merchant
  id + their public key; you generate and register your keypair.
  Production requires a Nagad merchant agreement.

## Manual payments

Super Admins can record an offline collection (bank transfer / manual
bKash verified outside the gateway) via
`POST /platform/businesses/:id/manual-payment`. It is stored with
`gateway=MANUAL`, `manual=true`, the recording admin and reference, and
audit-logged as `platform.manual_payment_recorded` — clearly distinct
from gateway-verified payments in history and reports.

## Testing

Integration tests mock the gateway HTTP layer (`GATEWAY_HTTP` provider)
and exercise the real verification code: valid SSLCommerz IPN activates
once + replay idempotent, amount mismatch and bad hash fail closed,
bKash execute/query verification, Nagad RSA encrypt/sign round-trip, and
unconfigured-gateway 503. No test marks a real payment successful.
Before go-live, run each provider's sandbox end-to-end with their test
credentials and confirm IPN/callback delivery to `PUBLIC_API_URL`.
