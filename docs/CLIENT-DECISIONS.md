# What we still need

Nothing here was guessed. Until an item is supplied, the sandbox shows a `[bracketed]` note or a "Sample listing" tag, and production shows nothing.

## From Flo (all can be entered in the back office)
| Needed | Where it goes | What happens until then |
|---|---|---|
| Real products: names, prices, sizes, counts, descriptions | Products | Eight sample listings with made-up test prices, sandbox only. They can never appear or be bought in production |
| Scent notes, ingredients, materials | Product details | Left out |
| Original photos | Photos | The mockup copies are 548 px wide: fine for review, soft on large screens |
| Logo file, if there is one | Settings, Store name | The name in lettering, as in the mockup |
| Her story, in her words | Website text, Meet Flo | `[Flo's story]` |
| Phone, public email, business address (and whether to show it) | Settings | `[Phone]`, `[Email]` |
| Email for order alerts | Settings, Contact details | No owner alerts |
| Market dates and hours | Market dates | `[Dates and hours]` |
| Pickup: where, when | Settings, Pickup and shipping | "Practice pickup (test store only)" |
| Shipping: yes or no, prices, states | Settings, Pickup and shipping | Shipping is off |
| Sales tax: collect or not, rates. **Ask a tax professional** | Settings, Sales tax | Production checkout stays closed until answered |
| Returns, shipping, privacy and terms text | Settings, Store policies | Not published |
| Square or Stripe | Settings, Payments | Practice payments, sandbox only |

## From Veteran Web Works
| Needed | Why |
|---|---|
| Stripe platform account: test secret key, Connect client ID, webhook secret | "Connect Stripe" button. Stripe calls OAuth "not recommended" for new platforms: confirm it can be switched on ([PAYMENTS.md](PAYMENTS.md)) |
| Square application: sandbox app ID, secret, webhook signature key | "Connect Square" button |
| Mail server login, a verified sender address, approved test recipients | Until then every email is written and kept in the back office, and nothing is sent |
| GitHub secrets `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS` | Automatic deploys |
| Production domain, and approval to launch | No production deploy exists yet |
| Analytics website ID, if wanted | Umami stays off |

## Choices made that you may want to change
- Items are held for 35 minutes while a customer pays, because Stripe's shortest checkout is 30 minutes.
- The support role cannot refund, connect payments, invite people, or see customer names, emails and addresses.
- Newsletter sign-ups are stored. Nothing sends newsletters.
- "Sell in person" updates stock only. It does not talk to a card reader or to Square's point of sale.
- The market tip on product pages says "Want to see it first?" (the mockup said "smell"), because it also appears on jewelry and crystals.
