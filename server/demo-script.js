// The guided demo: a scripted reproduction against the bundled shop.
//
// It runs through the same pipeline as a real session - the steps are performed in the page
// by the recorder, recorded as actions, and the lines below are submitted as utterances and
// judged by the engine. Nothing about the verdicts is canned. The only scripted part is the
// voice: the words appear as if spoken, and are labelled as scripted in the timeline.

export const DEMO_SCRIPT = {
  name: 'Guided demo: checkout on Tapri',
  start: '?fresh=1',
  steps: [
    { type: 'wait', ms: 900 },
    { type: 'click', sel: '[data-testid="add-masala-chai"]', label: 'Add to cart (Masala Chai)' },
    { type: 'wait', ms: 250 },
    { type: 'click', sel: '[data-testid="add-masala-chai"]', label: 'Add to cart (Masala Chai)' },
    { type: 'say', text: 'I expect the cart count to be two.' },

    { type: 'click', sel: '[data-testid="cart-button"]', label: 'Cart' },
    { type: 'say', text: 'The total should be 300 rupees.' },

    { type: 'fill', sel: '[data-testid="coupon"]', value: 'CHAI10', label: 'Coupon code' },
    { type: 'click', sel: '[data-testid="apply-coupon"]', label: 'Apply' },
    { type: 'say', text: 'Now the total should be 270 rupees.' },

    { type: 'click', sel: '[data-testid="go-checkout"]', label: 'Checkout' },
    { type: 'say', text: 'The place order button should be disabled.' },

    { type: 'fill', sel: '#name', value: 'Asha Rao', label: 'Full name' },
    { type: 'fill', sel: '#email', value: 'asha@example.com', label: 'Email' },
    { type: 'fill', sel: '#address', value: '12 Lake View Road', label: 'Delivery address' },
    { type: 'fill', sel: '#pincode', value: '110001', label: 'PIN code' },
    { type: 'click', sel: '[data-testid="place-order"]', label: 'Place order' },
    { type: 'say', text: 'I expect an error, not success.', hold: 1800 }
  ]
};

// The same thing for a backend: the shop's orders API, with the kitchen's chat channel behind it.
// The requests are sent through the gateway, the backend's call to the chat service goes
// through the relay, and the lines are judged like any others.
export const SERVICE_DEMO_SCRIPT = {
  name: 'Guided demo: the orders API and the kitchen',
  kind: 'service',
  steps: [
    { type: 'wait', ms: 900 },
    {
      type: 'request', method: 'POST', path: '/api/orders', label: 'Place an order: two Masala Chai, with the CHAI10 coupon',
      body: { items: [{ id: 'masala-chai', qty: 2 }], coupon: 'CHAI10', customer: { name: 'Asha Rao', email: 'asha@example.com', address: '12 Lake View Road', pincode: '560001' } }
    },
    { type: 'say', text: 'It should return created, and the total should be 270 rupees.' },
    { type: 'say', text: 'A message should be posted to the kitchen channel.' },
    { type: 'say', text: 'The message should say total 270 rupees.' },
    { type: 'request', method: 'POST', path: '/api/orders', label: 'Place an order with nothing in it', body: { items: [], customer: { name: 'Asha Rao' } } },
    { type: 'say', text: 'It should return bad request, and it should not call Slack.', hold: 1800 }
  ]
};

// Requests worth trying against the demo's API, offered in the studio.
export const SERVICE_DEMO_PRESETS = [
  { label: 'Place an order', method: 'POST', path: '/api/orders', body: SERVICE_DEMO_SCRIPT.steps[1].body },
  { label: 'An order with no items', method: 'POST', path: '/api/orders', body: { items: [], customer: { name: 'Asha Rao' } } },
  { label: 'An order we do not deliver', method: 'POST', path: '/api/orders', body: { items: [{ id: 'samosa', qty: 1 }], customer: { name: 'Dev Patel', email: 'dev@example.com', address: '4 Park Street', pincode: '110001' } } },
  { label: 'List the products', method: 'GET', path: '/api/products' },
  { label: 'Check a coupon', method: 'GET', path: '/api/coupons/CHAI10' },
  { label: 'A coupon that does not exist', method: 'GET', path: '/api/coupons/FREE' }
];
