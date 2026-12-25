# Payments

Flo connects her own Square or Stripe account by pressing a button and signing in **on Square's or Stripe's site**. Money goes straight to her. Customers pay on the provider's hosted page, so card numbers never reach this store.

## How an order becomes paid
1. "Continue to payment" checks prices, totals and stock on the server and holds the items, all in one database step.
2. The customer pays on the hosted page.
3. A signed webhook, the customer coming back, or a timer each only cause **a look-up at the provider**. The order is paid when the provider says so and the amount and currency match.
4. Unpaid holds end after 35 minutes. The hosted page is closed first; if the provider cannot be reached, the items stay on hold.
5. If money arrives after the item was sold elsewhere, the order is marked "needs your attention" and Flo is emailed. It is never hidden, and stock never goes below zero.

Repeated webhooks, double clicks and retries are safe: each step has a unique key.

## Stripe (sandbox)
1. In a Stripe **test mode** platform account, turn on Connect and check that **OAuth** can be enabled under Connect settings. Stripe does not recommend OAuth for new platforms, so if it is refused, tell the developer: the connect step would move to Stripe's Account Links.
2. Add the redirect address `https://flowcrystals.vwwsandbox.com/admin/payments/stripe/callback`.
3. Add a webhook that **listens to connected accounts**, at `https://flowcrystals.vwwsandbox.com/webhooks/stripe`, for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created`, `refund.updated`, `refund.failed`, `account.application.deauthorized`.
4. Set `STRIPE_SECRET_KEY` (`sk_test_…`), `STRIPE_CLIENT_ID`, `STRIPE_WEBHOOK_SECRET` and restart.

## Square (sandbox)
1. Create an application in the Square Developer Console. Under OAuth, sandbox: redirect address `https://flowcrystals.vwwsandbox.com/admin/payments/square/callback`.
2. Webhook subscription, sandbox: exactly `https://flowcrystals.vwwsandbox.com/webhooks/square`, for `payment.updated`, `refund.updated`, `oauth.authorization.revoked`.
3. Set `SQUARE_APP_ID` (`sandbox-sq0idb-…`), `SQUARE_APP_SECRET`, `SQUARE_WEBHOOK_KEY` and restart.
4. Before pressing Connect, open the sandbox test account's Dashboard from the Developer Console in the same browser. Square requires this in its sandbox.

## Not yet proven
The provider code is tested with stand-ins for both providers and real signature checks. **No real Square or Stripe sandbox payment has been made**, because there are no credentials yet. With credentials, do this for each provider: connect; pay; decline (`4000 0000 0000 0002` on Stripe); abandon; refund part, then the rest; press "resend" on a webhook; disconnect from the provider's side.
