# Tapri: the app under test

Tapri is a small storefront that EXPECT is demonstrated and tested against. It knows nothing
about EXPECT. It ships with nine real bugs, one per common class, so there is a known answer
to check EXPECT's verdicts against. Seven are in the page; two are in the backend, where no
page shows them.

`public/` is the released build (v1.4.2, with the bugs). `fixed/` holds the corrected version of
each affected module (v1.4.3). The footer link, or `POST api/build {"build":"fixed"}`, switches
between them, the way deploying a fix would.

| # | Class | Where | What goes wrong | Say this to catch it |
|---|-------|-------|-----------------|----------------------|
| 1 | State | `public/js/cart-count.js` | The cart badge counts distinct products, not quantities. Add the same item twice and it still shows 1. | "I expect the cart count to be two." |
| 2 | Validation | `public/js/checkout-form.js` | `form.checkValidity` is referenced, not called, so "Place order" is never disabled. | "The place order button should be disabled." |
| 3 | Error handling | `public/js/checkout-form.js` | The response status is ignored: a rejected order still shows "Order placed!", then throws. | "I expect an error, not success." |
| 4 | Pricing | `public/js/pricing.js` | A 10% coupon takes off 10 rupees instead of 10 percent. | "Now the total should be 270 rupees." |
| 5 | Stale UI | `public/js/cart-view.js` | Removing a line does not redraw the order summary. | "The total should go down." |
| 6 | Search | `public/js/search.js` | Search is case-sensitive: "chai" finds nothing. | "I should see Masala Chai." |
| 7 | Exception | `public/js/product-details.js` | Opening details for a product without ingredients throws; the dialog never opens. | "I should see a dialog." / "No console errors." |
| 8 | Integration | `notify.js` | New orders are posted to `#kitchen-orders`, a channel that was renamed. The chat service answers 200 with `ok: false`, nobody checks, and the API still answers 201. The kitchen never hears. | "A message should be posted to the kitchen channel." / "It should succeed." |
| 9 | Integration | `notify.js` | The message quotes the subtotal, so an order with a coupon is announced at the wrong amount. | "The message should say total 270 rupees." |

To trigger bug 3 with a form the browser considers valid, use a PIN code outside the delivery
area (anything not starting with 56, for example 110001): the server answers 422.

Bugs 8 and 9 are behind the response: `POST api/orders` returns 201 with the right total either
way, so a test that looks at the response passes. They show when EXPECT records the backend
(the calls it makes go through EXPECT's relay). The chat service is a stand-in, `chat-stub.js`,
which answers the way Slack's Web API does; set `CHAT_API_URL` to use it or any other.

Run it on its own: `node demo-shop/server.js` then open http://localhost:4000.
