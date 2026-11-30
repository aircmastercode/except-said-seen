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
