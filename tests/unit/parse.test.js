// The parser's contract, one sentence per line: what was said -> how EXPECT reads it.
// The right-hand side is the compact form from brief.js. Every line here was reviewed by hand.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUtterance, makeTarget } from '../../engine/parse.js';
import { brief } from './brief.js';

const TABLE = [
  ["I expect the cart count to be two.", "text eq 2 @cart count"],
  ["I expect cart count two", "text eq 2 @cart count"],
  ["cart should show 2", "text eq 2 @cart"],
  ["The cart badge should say 2 items", "text eq 2 @cart badge"],
  ["I expect Pay to stay disabled", "state disabled @pay"],
  ["The place order button should be disabled.", "state disabled @place order button"],
  ["pay button disabled", "state disabled @pay button"],
  ["I expect an error, not success", "exists present [error] + exists absent [success]"],
  ["I expect an error instead of success.", "exists present [error] + exists absent [success]"],
  ["I should see a success toast", "exists present [success]"],
  ["I should see an error message saying email is required", "exists present [error] \"email is required\""],
  ["I expect an error saying first name is required", "exists present [error] \"first name is required\""],
  ["there should be an error under the email field", "exists present [error] in email field"],
  ["an error message should pop up saying invalid email", "exists present [error] \"invalid email\""],
  ["The total should be 2,998 rupees", "text eq 2998 INR @total"],
  ["total should be ₹300", "text eq 300 INR @total"],
  ["Total should equal three hundred", "text eq 300 @total"],
  ["the total should be at least 100", "text gte 100 @total"],
  ["the price should be between 100 and 200", "text between 100 ..200 @price"],
  ["the total should be less than 500", "text lt 500 @total"],
  ["the amount should be 1,499.50", "text eq 1499.5 @amount"],
  ["price should be 149 rupees and 50 paise", "text eq 149.5 INR @price"],
  ["discount should be 10 percent", "text eq 10 % @discount"],
  ["cart count should not be 1", "text ne 1 @cart count"],
  ["the heading should say Welcome back", "text contains \"Welcome back\" @heading"],
  ["The button should say \"Pay now\"", "text contains \"Pay now\" @button"],
  ["the button text should be Pay now", "text equals \"Pay now\" @button"],
  ["the button should say sign in", "text contains \"sign in\" @button"],
  ["the email field should be empty", "state empty @email field"],
  ["the name field should contain Tanush", "text contains \"Tanush\" @name field"],
  ["quantity of masala chai should be 2", "text eq 2 @quantity in masala chai"],
  ["the first item should be masala chai", "text equals \"masala chai\" @item #1"],
  ["the second item's price should be 150", "text eq 150 @price in item #2"],
  ["the first inventory item price should be 7.99", "text eq 7.99 @inventory item price #1"],
  ["the terms checkbox should be checked", "state checked @terms checkbox"],
  ["the terms and conditions checkbox should be checked", "state checked @terms and conditions checkbox"],
  ["the submit button should not be clickable", "state disabled @submit button"],
  ["I should not be able to click pay", "state disabled @pay"],
  ["I should be able to click the checkout button", "state enabled @checkout button"],
  ["it should not let me pay", "state disabled @pay"],
  ["it should stop me from paying", "state disabled @pay"],
  ["the email field should be required", "state required @email field"],
  ["the password field should be focused", "state focused @password field"],
  ["the toggle should be on", "state on @toggle"],
  ["both buttons should be disabled", "state disabled @buttons (all)"],
  ["the button should be visible and enabled", "exists present @button + state enabled @button"],
  ["the button should be visible and not disabled", "exists present @button + state enabled @button"],
  ["name and email should be empty", "state empty @name and email"],
  ["the dropdown should be open", "state open @dropdown"],
  ["the modal should close", "state closed [dialog]"],
  ["the spinner should go away", "exists gone [spinner]"],
  ["the dialog should be visible", "exists present [dialog]"],
  ["the login button should be hidden", "exists gone @login button"],
  ["the error should disappear", "exists gone [error]"],
  ["the success message should not appear", "exists absent [success]"],
  ["no success message should appear", "exists absent [success]"],
  ["there should not be any error", "exists absent [error]"],
  ["I shouldn't see a success message", "exists absent [success]"],
  ["there should be a loading spinner", "exists present [spinner]"],
  ["the button should show a spinner", "exists present [spinner] in button"],
  ["this should be disabled", "state disabled @<pointer>"],
  ["this should say 2", "text eq 2 @<pointer>"],
  ["this button should be enabled", "state enabled @<pointer> button"],
  ["that should not be there", "exists absent @<pointer>"],
  ["it should be greyed out", "state disabled @<last>"],
  ["it should say 2", "text eq 2 @<last>"],
  ["it should say order placed", "exists present \"order placed\""],
  ["I should see order placed", "exists present @order placed"],
  ["I should see the text order placed", "exists present \"order placed\""],
  ["the toast should say order placed", "text contains \"order placed\" [toast]"],
  ["there should be 3 items in the cart", "count eq 3 @items in cart"],
  ["I should see two products", "count eq 2 @products"],
  ["the cart should have 2 items", "count eq 2 @items in cart"],
  ["2 items in the cart", "count eq 2 @items in cart"],
  ["there should be no items in the cart", "count eq 0 @items in cart"],
  ["three items should be in the cart", "count eq 3 @items in cart"],
  ["the list should show at least 5 results", "count gte 5 @results in list"],
  ["there should be 6 inventory items", "count eq 6 @inventory items"],
  ["I should be on the checkout page", "url on \"checkout\""],
  ["I should not be on the checkout page", "url on \"checkout\" not"],
  ["I should still be on the checkout page", "url on \"checkout\""],
  ["it should take me to the cart", "url on \"cart\""],
  ["it should redirect to the login page", "url on \"login\""],
  ["I should be redirected to the home page", "url on \"homepage\""],
  ["the url should contain /checkout", "url contains \"/checkout\""],
  ["the url should be /cart", "url equals \"/cart\""],
  ["the url should end with /orders", "url endsWith \"/orders\""],
  ["I should stay on the same page", "url unchanged"],
  ["the page should not reload", "url unchanged"],
  ["the page title should be Orders", "title equals \"Orders\""],
  ["checkout page", "url on \"checkout\""],
  ["the api should return 200", "network status 200"],
  ["the orders request should fail with a 400", "network status 400 @orders"],
  ["the request to /api/orders should return 201", "network status 201 @/api/orders"],
  ["the checkout api should not be called", "network notCalled @checkout"],
  ["it should call the orders api once", "network called 1 @orders"],
  ["a post request should be sent to /api/orders", "network called POST @/api/orders"],
  ["I should get a 400", "network status 400"],
  ["the server should respond with a 500", "network status 500"],
  ["the save api should succeed", "network status \"ok\" @save"],
  ["the api call should take less than 500 milliseconds", "network duration 500"],
  ["no failed requests", "network allOk"],
  ["no console errors", "console none"],
  ["there should be no errors in the console", "console none"],
  ["the console should be clean", "console none"],
  ["there should not be any javascript errors", "console none"],
  ["the total should go down", "change decrease @total"],
  ["the total should increase by 150", "change increase by 150 @total"],
  ["the cart count should go up by one", "change increase by 1 @cart count"],
  ["the price should not change", "change unchanged @price"],
  ["the total should stay the same", "change unchanged @total"],
  ["nothing should happen", "activity nothing"],
  ["the cart count is 2", "text eq 2 @cart count"],
  ["the button says pay", "text contains \"pay\" @button"],
  ["I expect the cart count is 2", "text eq 2 @cart count"],
  ["the cart isn't empty", "state filled @cart"],
  ["I don't see an error", "exists absent [error]"],
  ["it shows 1 but it should show 2", "text eq 2 @<last>"],
  ["the cart shows 1, it should be 2", "text eq 2 @cart"],
  ["the count should be two, not one", "text eq 2 @count"],
  ["it should say 2 instead of 1", "text eq 2 @<last>"],
  ["I was expecting an error here", "exists present [error]"],
  ["this was supposed to be disabled", "state disabled @<pointer>"],
  ["I expected the cart to show 2", "text eq 2 @cart"],
  ["I'd expect the total to be 300", "text eq 300 @total"],
  ["I expect to see an error", "exists present [error]"],
  ["the cart must show 2 and the total must be 300", "text eq 2 @cart + text eq 300 @total"],
  ["The cart count should be 2. The total should be 300 rupees.", "text eq 2 @cart count + text eq 300 INR @total"],
  ["Expect: cart count 2, total 300", "text eq 2 @cart count + text eq 300 @total"],
  ["when I click pay, it should show an error", "exists present [error] when:present:click pay"],
  ["after clicking pay I should see an error", "exists present [error] when:past:click pay"],
  ["when I click the pay button the total should be 300", "text eq 300 @total when:present:click pay button"],
  ["it should show an error when I click pay", "exists present [error] when:present:click pay"],
  ["the place order button should be disabled until I fill the form", "state disabled @place order button"],
  ["pay should be disabled because the form is empty", "state disabled @pay"],
  ["since the cart is empty, checkout should be disabled", "state disabled @checkout"],
  ["the payment should fail", "outcome failure"],
  ["the order should go through", "outcome success"],
  ["the form should not submit", "outcome failure"],
  ["the order should not be placed", "outcome failure"],
  ["it should work", "outcome success"],
  ["it should look good", "note"],
  ["the button should be red", "note"],
  ["why is the cart showing one", "note"],
  ["um so basically the cart count should like be 2 you know", "text eq 2 @cart count"],
  ["error toast", "exists present [error]"],
  ["no error", "exists absent [error]"],
  ["expect error", "exists present [error]"],
  ["should be disabled", "state disabled @<last>"],
  ["It should say member since 2020", "exists present \"member since 2020\""],
  ["cart count do hona chahiye", "text eq 2 @cart count"],
  ["cart mein teen items hone chahiye", "count eq 3 @items in cart"],
  ["pay button disable hona chahiye", "state disabled @pay button"],
  ["error aana chahiye", "exists present [error]"],
  ["koi error nahi aana chahiye", "exists absent [error]"],
  ["success nahi dikhna chahiye", "exists absent [success]"],
  ["error aana chahiye, success nahi", "exists present [error] + exists absent [success]"],
  ["total 300 rupaye hona chahiye", "text eq 300 INR @total"],
  ["mujhe checkout page par hona chahiye", "url on \"checkout\""],
  ["total kam hona chahiye", "change decrease @total"],
  ["kuch nahi hona chahiye", "activity nothing"],
  ["email field khali hona chahiye", "state empty @email field"],
  ["page reload nahi hona chahiye", "url unchanged"],
  ["button par pay now likha hona chahiye", "text contains \"pay now\" @button"],
  ["do items dikhne chahiye", "count eq 2 @items"],
  // Found by using the demo shop the way a first-time user would.
  ["I should see an error saying not a valid coupon", "exists present [error] \"not a valid coupon\""],
  ["the status should say not found", "text contains \"not found\" @status"],
  ["the error should say not available", "text contains \"not available\" [error]"],
  ["masala chai should cost 150 rupees", "text eq 150 INR @price in masala chai"],
  ["the samosa costs 90", "text eq 90 @price in samosa"],
  ["the badge should say 3", "text eq 3 @badge"],
  ["the coupon should be applied", "text equals \"applied\" @coupon"],
  ["I should see 10% off", "exists present @10 percent off"],
  ["the cart should be empty", "state empty @cart"],
  ["the first product should be masala chai", "text equals \"masala chai\" @product #1"],
  // Speech arrives without commas, and typed sentences drop words. From a first real trial.
  ["the cart should only 1 quantitiy", "text eq 1 @cart"],
  ["cart should 2", "text eq 2 @cart"],
  ["the total should 300 rupees", "text eq 300 INR @total"],
  ["the list should 3 items", "count eq 3 @items in list"],
  ["cart quantity must be three it's showing four", "text eq 3 @cart quantity"],
  ["What card quantity must be three it's showing for", "text eq 3 @what card quantity"],
  ["the total should be 300 it shows 290", "text eq 300 @total"],
  ["the cart count should be two right now it says one", "text eq 2 @cart count"],
  ["the button should be disabled it is enabled", "state disabled @button"],
  ["I should see an error it is showing success", "exists present [error]"],
  ["the total should go down it stayed the same", "change decrease @total"],
  ["the heading should say it is working", "text contains \"it is working\" @heading"],
  ["the message should say sorry it is closed", "text contains \"sorry it is closed\" [toast]"],
  // People narrate while they test. Only what states an expectation is checked. From a real session with Wispr Flow.
  ["Here, I want the cart to be updated. It's not updating. It's still showing 1, while I have multiple times added the Masala Chai.", "change changed @cart"],
  ["Okay, checking if this is working or not.", "note"],
  ["Okay, I am clicking on the Add to Cart, and the cart is showing 1. Again, I am clicking on the Add to Cart in the Masala Chai, and it's showing a total of 2 items in the cart, so that is good.", "note"],
  ["Total cart items must be 3 and", "text eq 3 @cart count"],
  ["I am clicking add to cart twice and the cart count should be two", "text eq 2 @cart count"],
  ["I added masala chai two times. The cart count should be two. It is showing one.", "text eq 2 @cart count"],
  ["The cart count should be 2. No console errors.", "text eq 2 @cart count + console none"],
  ["The cart count is 2. The total is 300.", "text eq 2 @cart count + text eq 300 @total"],
  // Said while pointing at things on a real site.
  ["These are the numbers which are correct.", "note"],
  ["This is Tanush Singhal written over here.", "text equals \"Tanush Singhal\" @<pointer>"],
  ["This is the image.", "text equals \"the image\" @<pointer>"],
  ["Here, this is \"ask my AI twin\" on it. Hey, I'm", "text equals \"ask my AI twin\" @<pointer>"],
  ["This looks fine", "note"],
];

test(`parser reads ${TABLE.length} phrasings as intended`, () => {
  const wrong = [];
  for (const [said, expected] of TABLE) {
    const got = parseUtterance(said).expectations.map(brief).join(' + ');
    if (got !== expected) wrong.push(`\n  said:     ${said}\n  expected: ${expected}\n  got:      ${got}`);
  }
  assert.equal(wrong.length, 0, `${wrong.length} sentence(s) read differently:${wrong.join('')}`);
});

test('every expectation explains how it was understood', () => {
  for (const [said] of TABLE) {
    for (const e of parseUtterance(said).expectations) {
      if (e.kind === 'note') assert.ok(e.why, `a note says why it is not checkable: ${said}`);
      else assert.ok(e.understood && e.understood.length > 3, `"${said}" has a readable interpretation`);
    }
  }
});

test('nothing said, or noise, produces nothing to check', () => {
  assert.deepEqual(parseUtterance('').expectations, []);
  assert.deepEqual(parseUtterance('   ').expectations, []);
  assert.equal(parseUtterance('hmm okay').expectations.every((e) => e.kind === 'note'), true);
});

test('a sentence that cannot be checked is kept as a note with a reason, never dropped', () => {
  const vague = parseUtterance('it should look good').expectations[0];
  assert.equal(vague.kind, 'note');
  assert.match(vague.why, /too vague/);
  // "It should work" is not vague: it says the action succeeds, which the page and the network show.
  assert.equal(parseUtterance('it should work').expectations[0].kind, 'outcome');
  const visual = parseUtterance('the button should be red').expectations[0];
  assert.match(visual.why, /colours or styling/);
  const question = parseUtterance('why is the cart showing one').expectations[0];
  assert.match(question.why, /question or an observation/);
});

test('quoted values keep their exact text and case', () => {
  const [e] = parseUtterance('The button should say "Pay NOW!"').expectations;
  assert.equal(e.value, 'Pay NOW!');
  assert.equal(e.quoted, true);
});

test('unquoted values are shown the way they were said', () => {
  assert.equal(parseUtterance('the heading should say Welcome Back Tanush').expectations[0].value, 'Welcome Back Tanush');
  assert.equal(parseUtterance('the page title should be Orders').expectations[0].value, 'Orders');
});

test('Hinglish is rewritten to English and flagged', () => {
  const r = parseUtterance('cart mein teen items hone chahiye');
  assert.equal(r.lang, 'hinglish');
  assert.equal(r.normalized, 'there should be 3 items in cart');
  assert.equal(parseUtterance('the cart count should be 2').lang, 'en');
  // English words that merely look like Hindi particles do not trigger it.
  assert.equal(parseUtterance('the par value should be 2').lang, 'en');
});

test('targets carry the hints the resolver needs', () => {
  assert.deepEqual(pick(makeTarget('the pay button'), ['phrase', 'typeHint', 'tokens']), { phrase: 'pay button', typeHint: 'button', tokens: ['pay', 'button'] });
  const scoped = makeTarget('quantity of masala chai');
  assert.equal(scoped.head, 'quantity');
  assert.deepEqual(scoped.scopeTokens, ['masala', 'chai']);
  assert.equal(makeTarget('the second item').ordinal, 2);
  assert.equal(makeTarget('the last row').ordinal, -1);
  assert.equal(makeTarget('this').deictic, 'pointer');
  assert.equal(makeTarget('it').deictic, 'last');
  assert.equal(makeTarget('all the buttons').quant, 'all');
  const kind = makeTarget('email error message');
  assert.equal(kind.kindOf, 'error');
  assert.deepEqual(kind.tokens, ['email']);
  // A name that contains a preposition keeps all its words.
  assert.deepEqual(makeTarget('terms of service link').allTokens, ['terms', 'service', 'link']);
  assert.deepEqual(makeTarget('name and email').parts, ['name', 'email']);
});

test('conditions say whether the action already happened', () => {
  assert.equal(parseUtterance('when I click pay, it should show an error').expectations[0].cond.tense, 'present');
  assert.equal(parseUtterance('after clicking pay I should see an error').expectations[0].cond.tense, 'past');
  assert.equal(parseUtterance('when I clicked pay it should have shown an error').expectations[0].cond.tense, 'past');
});

function pick(obj, keys) {
  return Object.fromEntries(keys.map((k) => [k, obj[k]]));
}
