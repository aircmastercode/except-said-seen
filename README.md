# EXPECT: Said ≠ Seen

**Speak what you expect while you reproduce a bug. EXPECT lines up what you said with what the app actually did, and hands you the bug report and the failing test.**

Hackathon submission for Track 1, Voice-first tools.

![The report: what was said, what the app did, and the code suspected of causing it](docs/img/report.png)

## Run it

```bash
git clone https://github.com/aircmastercode/except-said-seen.git
cd except-said-seen
docker compose up --build
```

Open **http://localhost:3000** and click **Run the guided demo**.

No API keys, no `.env` file and no other services are needed. The image is Node plus the source; there is no install step.

Without Docker: `npm start` (Node 20 or newer; developed and tested on Node 24). EXPECT has no runtime dependencies.

## What you will see

The guided demo takes about 40 seconds and needs no microphone. It reproduces a checkout bug in a small shop that ships inside EXPECT, saying five things out loud along the way:

| Step | Said | Seen |
|---|---|---|
| Add Masala Chai twice | "I expect the cart count to be two." | The badge shows 1 |
| Open the cart | "The total should be 300 rupees." | ₹300 (this one is right) |
| Apply coupon CHAI10 | "Now the total should be 270 rupees." | ₹290 |
| Go to checkout | "The place order button should be disabled." | It is enabled |
| Place an order the server rejects | "I expect an error, not success." | "Order placed!" appears |

![Recording: the app on the left, what was said and seen on the right](docs/img/recording.png)

When it stops you get a report. For each mismatch it shows what was said, what was seen, the request or console error behind it, and the lines of source most likely responsible. The first one points at this, in the shop's own code:

```js
// The number shown on the cart badge in the header.
export function cartCount(cart) {
  return cart.lines.length;
}
```

From the report you can copy a GitHub issue, download a Playwright test in which every sentence you said is an assertion, and press **Re-run against the fixed build**. The shop has a second build with its bugs fixed; the same steps and the same sentences then come out green:

![After the fix: every mismatch has become a match](docs/img/after-fix.png)

## Why

The parts of a bug report that developers find most useful (exact steps, the error behind it, a test case) are the parts reporters find hardest to give ([Bettenburg et al., 2008](https://thomas-zimmermann.com/publications/files/bettenburg-fse-2008.pdf)). A test needs an expected result, and the reporter knows that only at the moment it goes wrong. Writing it down means stopping the reproduction, and by then the moment has passed.

While you reproduce a bug your hands and eyes are busy. Your voice is not. What you would mutter anyway ("that should say two") is exactly the missing half of the report. EXPECT records the other half (every action, what was on screen and when, each request, each console error) and compares the two.

## Using your voice

Voice input is [Wispr Flow](https://wisprflow.ai). EXPECT has no speech engine of its own: Flow turns what you say into text, and EXPECT takes that text the moment it lands and checks it against the page. No key is needed.

| Way | How | Notes |
|---|---|---|
| **Wispr Flow** (desktop app) | In the app under test, tap `Ctrl`. A small field opens at the bottom of the page. Hold Flow's key (`Fn` on a Mac) and say what you expect. | EXPECT recognises the inserted text as dictation, submits it without another keypress, and gives focus back to where you were. A word that was mis-heard is reported, not hidden ("heard card, matched cart"). |
| Wispr Flow, without the `Ctrl` tap | Just hold Flow's key and speak. | With no text field focused, what Flow types has nowhere to go in the app, so EXPECT takes it. If one of the app's own fields has focus, start with "expect ..." and EXPECT takes the sentence and leaves that field untouched. |
| Wispr Flow API (optional key) | Hold `Option` (`Alt`) and talk. | Only with `WISPR_API_KEY` set. The audio is transcribed by the Wispr Flow API with your app's vocabulary as context. |
| Typing | The field in the side panel, or tap `Ctrl` and type. | For correcting a sentence, or on a machine without Wispr Flow. The panel shows how the sentence is being read before you add it. |
| "this" | Hover an element and say "this should be disabled". | "This" is whatever the pointer is on. "It" is the element you last used. |

`Esc` cancels. A sentence that was mis-heard can be corrected in place in the timeline, and is judged again.

## What you can say

EXPECT reads plain sentences. There is no syntax to learn.

| About | Examples |
|---|---|
| A value or text | "the cart count should be two" · "the total should be at least 100" · "the heading should say Welcome back" · "masala chai should cost 150 rupees" |
| A state | "the place order button should be disabled" · "the terms checkbox should be checked" · "the email field should be empty" · "the cart should be empty" |
| Something appearing or not | "I expect an error, not success" · "I should see an error saying email is required" · "the spinner should go away" · "I should see a dialog" |
| How many | "there should be 3 items in the cart" · "I should see two products" · "there should be no results" |
| A change | "the total should go down" · "the subtotal should go up by 250" · "the price should not change" |
| Where you are | "I should be on the checkout page" · "the url should contain /orders" · "the page title should be Orders" |
| The network | "the orders request should return 201" · "the checkout api should not be called" · "no failed requests" |
| The console | "no console errors" |
| What happens next | "when I click pay, it should show an error" (waits for that click) |
| An outcome | "the payment should fail" · "the order should go through" · "nothing should happen" |

Hinglish works too: "cart count do hona chahiye", "error aana chahiye, success nahi", "cart mein teen items hone chahiye".

Say it the way it comes out. Speech arrives without commas, so "cart quantity must be three it's showing four" is read as "cart quantity is 3". You can talk around it too: in "I want the cart to update. It's still showing 1, and I have added it twice", only the first sentence is checked. A sentence needs "should", "must", "expect" or "I want" to count as an expectation; the rest is what you did or saw, which is for EXPECT to report.

A sentence EXPECT cannot turn into a check ("it should work", "the button should be red") is kept in the report as a note with the reason. It is never dropped and never guessed at.

Every verdict is one of three things: **Said = Seen**, **Said ≠ Seen**, or **not verified**, with the reason. "Not verified" is used when the page gives no evidence either way; EXPECT does not turn that into a pass or a fail.

## Your own app

On the start screen, paste your app's URL under **Test your own app**. EXPECT serves it through a proxy with the recorder added. Nothing in your app changes, and its cookies and logins work as usual.

![A public practice site, logged in and recorded inside EXPECT](docs/img/third-party.png)

This is [saucedemo.com](https://www.saucedemo.com), a public site for practising test automation, signed in as its `problem_user`. EXPECT had never seen it. Seven sentences were said. Five matched. The two that did not are real defects of that user: adding a second item left the cart badge at 1, and sorting by price left the first price at $29.99 instead of $7.99. Scanning the site's public repository first attached, to each, the React components where those elements are defined.

Notes:

- EXPECT running in Docker reaches an app on your machine. Type `http://localhost:5173` as you normally would. On Linux, start your dev server on all interfaces (for example `vite --host`).
- This uses `app.localhost`, which Chrome, Edge and Firefox resolve to your machine. In Safari, or when the proxy does not suit your app, add one line to your app instead (the start screen shows it):

  ```html
  <script src="http://localhost:3000/__expect__/recorder.js"></script>
  ```

## Repo X-ray

Optional. Give EXPECT a GitHub URL or a folder and it scans the source (HTML, JSX/TSX, Vue, Svelte, JS/TS and common template formats) for elements and their test ids, routes, requests, functions, the lines that change the page, and messages. No build and no install of the scanned code; a public repository is read from its tarball in memory.

It is used for two things:

1. **Suspect code.** A mismatch about an element leads to the line that sets it and the function that computes it. A mismatch after a failed request leads to the server line that produced that response. A console error leads to the line in its stack.
2. **Naming.** Names from the source become extra names for what is on the page (the count badge is also "cart"), so a loosely worded phrase lands on the right element. With a Wispr Flow API key, the same vocabulary is sent as context for transcription.

The demo shop's source is scanned at start-up, which is why the guided demo's report has suspect code with no setup.

## What comes out

- **A GitHub issue** in Markdown: title, a Said / Expected / Seen table, numbered steps with each sentence placed after the step it was said about, the failed requests and console errors, the suspect code, and the failing test. One button opens a prefilled new issue on a repository you name.
- **A Playwright test.** Each step uses the most stable locator recorded for that element. Each sentence is a soft assertion labelled with your words, so one run reports every mismatch:

  ```ts
  // Said: "I expect the cart count to be two."
  //   when recorded: "Cart count" badge shows 1  [MISMATCH]
  await soft(page.getByTestId('cart-count'), 'Said: "I expect the cart count to be two."').toHaveText(/…2…/);
  ```

- **The recording** as JSON.
- **Re-run.** EXPECT repeats the steps in the app and checks the same sentences again, then shows before and after side by side.

## Optional keys

Everything above works with none of these. Copy `.env.example` to `.env` only if you want one.

| Variable | What it adds |
|---|---|
| `WISPR_API_KEY` | Adds push-to-talk: hold `Option` and the audio is transcribed by the Wispr Flow API, with your app's vocabulary and the text on screen as context. |
| `LLM_API_KEY` (+ `LLM_BASE_URL`, `LLM_MODEL`) | Any OpenAI-compatible endpoint. Used only to rephrase a sentence the parser could not read; the rephrasing must then pass the same parser. A model never decides a verdict. |
| `EXPECT_TARGET` | The app the proxy points at before you choose one. |

A key left at its placeholder value counts as not set. The start screen shows the state of each.

## How it works

```
        you speak                         you click, type, navigate
            │                                        │
   Wispr Flow dictation               recorder inside the app under test
            │                         actions · page snapshots · requests · console
            ▼                                        ▼
      ┌───────────┐   expectations   ┌──────────────────────────┐
      │  parser   │ ───────────────▶ │  timeline of the session │
      └───────────┘                  └──────────────────────────┘
                                                  │
                    which action each sentence is about,
                    and the moment the page had settled
                                                  ▼
                                           ┌────────────┐      ┌─────────────┐
                                           │  verdicts  │ ◀─── │  repo X-ray │
                                           └────────────┘      └─────────────┘
                                                  │
                        report · GitHub issue · Playwright test · re-run
```

- **The engine is deterministic.** Parsing, finding the element a phrase names, and judging are rules, not a model. The same recording always gives the same report, and it works offline. The engine has no dependencies and also runs in the browser, which is how the side panel previews a sentence as you type.
- **Timing is part of the answer.** A sentence is judged against the page after it settled following the action it is about, with a short grace period, and before your next action. A toast that came and went while you were still talking counts as shown. A label that flashed ("Added") and reverted did say it.
- **The recorder only observes.** It listens passively, never changes the page beyond its own small overlay, never throws into the app, and masks passwords and similar fields. Recordings stay on your machine, in `./data` or the Docker volume.

## Tests

```bash
npm install          # development only: Playwright
npm test             # 98 unit tests, about 6 seconds
npm run test:e2e     # 19 browser tests in your installed Chrome, about 3 minutes
```

- The parser is pinned by a table of 200 sentences, each reviewed by hand.
- The evaluator, the X-ray, and the server and proxy (over real HTTP) have their own suites.
- The browser tests drive the real studio and recorder: the guided demo and its re-run, dictation arriving as a paste, the proxy with cookies, the one-line snippet, and the Wispr Flow API path against a stand-in server with Chrome's fake microphone.
- The exported Playwright test is itself run: it must fail on the shop's buggy build, naming each mismatched sentence, and pass on the fixed build.
- All seven bugs seeded in the demo shop (see `demo-shop/BUGS.md`) are caught in a real browser and confirmed gone on the fixed build.

## Limits

- The parser is rule-based. It reads many phrasings, not all. What it cannot read becomes a note rather than a guess.
- It checks behaviour and content, not colours, layout or animation.
- It sees the page's own DOM, including open shadow roots. It does not see inside cross-origin iframes or canvas-drawn interfaces.
- EXPECT needs a server that keeps running. On a serverless host such as Vercel the main screen loads, but a recording cannot work, and the start screen says so.
- The proxy does not rewrite addresses written inside your app's code. An app that hard-codes its own origin, uses a service worker, or sends you to another site to sign in may need the one-line snippet instead.
- Voice needs Wispr Flow. On a machine without it, sentences are typed.
- Wispr Flow dictation was tested with pasted text in a real browser, which is how Flow delivers it. The Wispr Flow API path was tested against a stand-in for the API, not with a live key.
- The X-ray reads source text; it does not run or type-check it. Suspects are leads, ranked, not proof.

## Layout

```
engine/      parser, element resolver, evaluator, timeline alignment, exporters   (pure JS, no dependencies)
recorder/    the script that runs inside the app under test, and its voice overlay
server/      HTTP server, live session hub, proxy, repo X-ray, optional integrations
studio/      the UI: start screen, live timeline, report                          (no framework, no build step)
demo-shop/   the app under test: a small shop with seven seeded bugs and a fixed build
tests/       unit tests (node:test) and browser tests (Playwright)
```

## License

MIT
