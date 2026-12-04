# EXPECT: Said ≠ Seen

**Speak what you expect while you test. EXPECT lines up what you said with what the software actually did, and hands you the bug report and the failing test.**

It works on a web page, on a backend that has no page at all (an API, a Slack bot, a webhook handler), and on both at once.

Hackathon submission for Track 1, Voice-first tools.

## Run it

```bash
git clone https://github.com/aircmastercode/except-said-seen.git
cd except-said-seen
docker compose up --build
```

Open **http://localhost:3000** and click **Run the guided demo**, then **Run the backend demo**.

No API keys, no `.env` file and no other services are needed. The image is Node plus the source; there is no install step.

Without Docker: `npm start` (Node 20 or newer; developed and tested on Node 24). EXPECT has no runtime dependencies.

To host a copy, use a service that keeps one container running (`render.yaml` is a ready blueprint for Render). A hosted copy records its built-in shop and its orders API; recording your own app or service is for a copy on your own machine.

## What you will see

Both demos take under a minute and need no microphone. They run against a small shop that ships inside EXPECT, with real bugs in it.

**The guided demo** reproduces a checkout bug in the shop's page, saying five things out loud along the way:

| Step | Said | Seen |
|---|---|---|
| Add Masala Chai twice | "I expect the cart count to be two." | The badge shows 1 |
| Open the cart | "The total should be 300 rupees." | ₹300 (this one is right) |
| Apply coupon CHAI10 | "Now the total should be 270 rupees." | ₹290 |
| Go to checkout | "The place order button should be disabled." | It is enabled |
| Place an order the server rejects | "I expect an error, not success." | "Order placed!" appears |

**The backend demo** uses no page. It sends two requests to the shop's orders API, which tells the kitchen about each new order in a chat channel:

| Request | Said | Seen |
|---|---|---|
| `POST /api/orders` (two Masala Chai, coupon CHAI10) | "It should return created, and the total should be 270 rupees." | 201, and `order.total` is 270 (both right) |
| | "A message should be posted to the kitchen channel." | The message went to `#kitchen-orders` and was not delivered: the chat service answered 200 with `ok: false`, `channel_not_found` |
| | "The message should say total 270 rupees." | It says "Total ₹300" |
| `POST /api/orders` with nothing in it | "It should return bad request, and it should not call Slack." | 400, and no call was made (both right) |

The response was a 201 with the right total. A test that looks at the response passes. What was wrong happened behind it, and nobody was told.

When a recording stops you get a report. For each mismatch it shows what was said, what was seen, the request or log line behind it, and the lines of source most likely responsible. For the kitchen message it points here, in the shop's own code:

```js
const KITCHEN_CHANNEL = '#kitchen-orders';

/** One line for the kitchen: what was ordered, and what it comes to after any coupon. */
export function orderMessage(order) {
  const items = order.lines.map((line) => `${line.qty} × ${line.name}`).join(', ');
  return `New order #${order.id}: ${items}. Total ₹${order.subtotal}`;
}
```

From the report you can copy a GitHub issue, download a test in which every sentence you said is an assertion, and press **Re-run against the fixed build**. The shop has a second build with its bugs fixed; the same steps and the same sentences then come out green, shown side by side with the first run.

## The problem

A test is two things: something to do, and what should happen when you do it. The second half is the hard one, and it has a name: the test oracle problem. When nothing written down says what is correct, "a human tester must verify whether software behaviour is correct", and the cost of that is the cost of writing the expected result down and of checking it ([Barr et al., *The Oracle Problem in Software Testing*, IEEE TSE 2015](https://doi.org/10.1109/TSE.2014.2372785)).

Bug reports show the same gap from the other side. The parts developers find most useful (exact steps, what was expected against what was observed, a test case) are the parts reporters find hardest to give ([Bettenburg et al., 2008](https://thomas-zimmermann.com/publications/files/bettenburg-fse-2008.pdf)).

The expected result exists in one place: the head of the person watching the software misbehave, at the moment it misbehaves. Writing it down means stopping, and by then the moment has passed. But while you test, your hands and eyes are busy and your voice is not. What you would mutter anyway ("that should say two") is exactly the missing half. Saying it costs nothing: speech is about three times faster than typing ([Ruan et al., 2017](https://doi.org/10.1145/3161187), measured on phones), and it does not take your hands off the app.

EXPECT records the other half (every action, what was on screen and when, each request and response, the calls a backend made, each log line) and compares the two.

## Why not ask an AI coding agent to test it?

An AI coding agent in your editor or terminal can read the repository, write a test and run it. What it does not have is the expected result. It works that out from the code, and the code is where the bug is.

This has been measured. LLM-written test assertions "mainly capture the actual program behavior making bug detection difficult" ([Konstantinou et al., 2024](https://arxiv.org/abs/2410.21136)). In agent-style workflows, where the model writes tests after it has seen the code, faults in the code "are systematically replicated in the associated test artifacts", so that wrong code and its tests are "mutually consistent, thereby masking defects rather than revealing them": tests written after faulty code caught 14% of the faults, against 25% for tests written without seeing it ([Konstantinou et al., 2026](https://arxiv.org/abs/2607.05139)).

The fix that study points at is independence: the expectation has to come from somewhere other than the implementation. In EXPECT it comes from you, and nothing else does any guessing.

| | An AI coding agent | EXPECT |
|---|---|---|
| Where "expected" comes from | Inferred from the code, or from a prompt you type | You, out loud, at the moment you see it |
| What it is checked against | What the model believes the code does, or a run it scripted itself | A recording of what really happened: the page, the requests, the calls your backend made, its log |
| Who decides the verdict | A model; the answer can change from run to run | Rules. The same recording always gives the same verdict, offline |
| When it cannot tell | Usually answers anyway | Says "not verified", and why |
| What it needs | A model, a key, your code in a prompt | Nothing: no key, no model, no network |
| What comes out | A change to your code | Evidence: a report a developer can act on, and a failing test whose assertions are your words |

The two fit together. The failing test and the report are what an agent needs in order to fix the bug and to know that it is fixed: hand them over, let it work, press re-run. EXPECT is the part that knows what "fixed" means.

## What it works on

| What you are testing | How EXPECT sees it |
|---|---|
| A web app, any framework | Served through EXPECT with the recorder added (nothing in the app changes), or one script tag |
| A REST or GraphQL API, in any language | Requests go through EXPECT's gateway; it records each one and what came back |
| A backend that talks to other services (Slack, Stripe, Twilio, email, anything over HTTP) | Point the service's base URL for them at EXPECT's relay; it passes each call on and records both sides |
| A Slack bot using the Events API or slash commands | The same two: Slack's requests arrive through the gateway, the bot's replies leave through the relay |
| A Slack, Discord or Telegram bot on a socket | The relay sees what it sends. Say what you did ("I mentioned the bot in the orders channel") and it is taken as the step |
| A page and its backend together | One recording: clicks and what the page showed, plus what the backend did because of them |
| Webhooks sent to you | Tunnel to EXPECT instead of to your service; the path is the same with `/__expect__/in` in front |
| Workers, queues, cron jobs, command-line tools | Pipe their output in, or post named events ("email.queued"); both can be spoken about |

What it does not see: the inside of a native mobile or desktop app (its backend, yes), anything drawn on a canvas, traffic that is not HTTP unless something reports it, and calls from a client library that cannot be pointed at another address.

## Using your voice

Voice input is [Wispr Flow](https://wisprflow.ai). EXPECT has no speech engine of its own: Flow turns what you say into text, and EXPECT takes that text the moment it lands and checks it. No key is needed.

| Way | How | Notes |
|---|---|---|
| **Wispr Flow** (desktop app) | Tap `Ctrl`. A small field opens at the bottom of the app under test (when recording a service, focus goes to the field in the side panel). Hold Flow's key (`Fn` on a Mac) and say what you expect. | EXPECT recognises the inserted text as dictation, submits it without another keypress, and gives focus back to where you were. A word that was mis-heard is reported, not hidden ("heard card, matched cart"). |
| Wispr Flow, without the `Ctrl` tap | Just hold Flow's key and speak. | With no text field focused, what Flow types has nowhere else to go, so EXPECT takes it. If one of the app's own fields has focus, start with "expect ..." and EXPECT takes the sentence and leaves that field untouched. |
| Wispr Flow API (optional key) | Hold `Option` (`Alt`) in the app under test and talk. | Only with `WISPR_API_KEY` set. The audio is transcribed by the Wispr Flow API with your app's vocabulary as context. |
| Typing | The field in the side panel, or tap `Ctrl` and type. | For correcting a sentence, or on a machine without Wispr Flow. The panel shows how the sentence is being read before you add it. |
| "this" | Hover an element and say "this should be disabled". | "This" is whatever the pointer is on. "It" is the element you last used, or the request you last sent. |

`Esc` cancels. A sentence that was mis-heard can be corrected in place in the timeline, and is judged again.

## What you can say

EXPECT reads plain sentences. There is no syntax to learn.

**About a page**

| About | Examples |
|---|---|
| A value or text | "the cart count should be two" · "the total should be at least 100" · "the heading should say Welcome back" · "masala chai should cost 150 rupees" |
| A state | "the place order button should be disabled" · "the terms checkbox should be checked" · "the email field should be empty" |
| Something appearing or not | "I expect an error, not success" · "I should see an error saying email is required" · "the spinner should go away" |
| How many | "there should be 3 items in the cart" · "I should see two products" · "there should be no results" |
| A change | "the total should go down" · "the subtotal should go up by 250" · "the price should not change" |
| Where you are | "I should be on the checkout page" · "the url should contain /orders" |
| The network and console | "the orders request should return 201" · "no failed requests" · "no console errors" |

**About a service**

| About | Examples |
|---|---|
| The status | "it should return 201" · "I should get not found" · "the response should be unauthorized" · "it should not return a 5xx" |
| Whether it worked | "it should succeed" · "the request should fail" · "it should return an error saying user not found" |
| A field | "the total should be 270" · "the second user's role should be editor" · "Bilal Khan's email should be bilal@ledger.test" · "the order should be delivered" |
| What is there | "the response should have a token" · "it should not return the password" · "last login should be null" · "the tags should be empty" |
| What kind of value | "the id should be a number" · "created at should be a date" · "the email should be a valid email" |
| How many | "it should return 3 users" · "the first order should have 2 items" · "every user should be active" |
| What it did to others | "it should call Stripe once" · "it should not call Slack" · "the Slack call should succeed" · "it should charge 300 rupees" |
| What it sent | "a message should be posted to the orders channel" · "the message should say new order" · "the bot should reply" · "an email should be queued" |
| How long | "it should respond in under 200 ms" |
| Its log | "the log should say order placed" · "there should be no errors in the logs" |

**About both**

| About | Examples |
|---|---|
| What happens next | "when I click pay, it should show an error" · "when I post an order, it should return 201" · "once the order is placed, a message should be sent" (waits for that action) |
| A condition that has to hold | "when the cart is empty, the checkout button should be disabled" (the cart is checked first; if it is not empty there is nothing to judge, and EXPECT says so) |
| A step it could not see | "I mentioned the bot in the orders channel" (with no page being recorded, taken as the step it reports) |

Hinglish works too: "cart count do hona chahiye", "error aana chahiye, success nahi", "status 404 hona chahiye".

Say it the way it comes out. Speech arrives without commas, so "cart quantity must be three it's showing four" is read as "cart quantity is 3". You can talk around it too: in "I want the cart to update. It's still showing 1, and I have added it twice", only the first sentence is checked. A sentence needs "should", "must", "expect" or "I want" to count as an expectation; the rest is what you did or saw, which is for EXPECT to report.

A sentence EXPECT cannot turn into a check ("it should work well", "the button should be red") is kept in the report as a note with the reason. It is never dropped and never guessed at.

Every verdict is one of three things: **Said = Seen**, **Said ≠ Seen**, or **not verified**, with the reason. "Not verified" is used when there is no evidence either way. Some examples of when EXPECT declines to judge:

- Five users are listed and you say "the role should be admin", without saying whose.
- You ask what a token is. It was hidden before it was stored, so only "it is set" can be checked.
- A message went to channel `C024BE91L` and you asked about "the orders channel". An id does not say which channel it is.
- You say "it should call Slack" while recording a page only. The page did not; whether the backend did cannot be seen from a page.

## Your own app

On the start screen, paste your app's URL under **Test your own app**. EXPECT serves it through a proxy with the recorder added. Nothing in your app changes, and its cookies and logins work as usual.

It was tried on [saucedemo.com](https://www.saucedemo.com), a public site for practising test automation, signed in as its `problem_user`. EXPECT had never seen it. Seven sentences were said. Five matched. The two that did not are real defects of that user: adding a second item left the cart badge at 1, and sorting by price left the first price at $29.99 instead of $7.99. Scanning the site's public repository first attached, to each, the React components where those elements are defined.

Notes:

- EXPECT running in Docker reaches an app on your machine. Type `http://localhost:5173` as you normally would. On Linux, start your dev server on all interfaces (for example `vite --host`).
- This uses `app.localhost`, which Chrome, Edge and Firefox resolve to your machine. In Safari, or when the proxy does not suit your app, add one line to your app instead (the start screen shows it):

  ```html
  <script src="http://localhost:3000/__expect__/recorder.js"></script>
  ```

## Your own backend

On the start screen, paste your service's URL under **Test a backend, an API or a bot**. There is no page, so the left side of the studio becomes a place to send requests from and a live view of what went over the wire. Nothing in your service changes.

**1. Send requests through EXPECT.** Use its address instead of your service's, with the same paths:

```bash
curl -i http://localhost:3000/__expect__/in/api/orders -d '{"items":[{"sku":"chai","qty":2}]}' -H 'content-type: application/json'
```

From the studio, curl, Postman, your front end, a test script or a tunnel; it makes no difference. Each request is passed on unchanged and written down with its response. Then say what should have come back.

**2. Let EXPECT see what your service calls.** Optional, and where the interesting bugs are. Point the base URL your service uses for another service at the relay, `http://localhost:3000/__expect__/relay/<host>/<path>`. The call is passed on to the real service with your real credentials; EXPECT records what was sent and what was answered.

```bash
# Slack, with Bolt for JavaScript or Python: one environment variable, no code change
SLACK_API_URL=http://localhost:3000/__expect__/relay/slack.com/api/

# anything else your code reads a base URL for
PAYMENTS_API_URL=http://localhost:3000/__expect__/relay/api.stripe.com
```

With Slack's Node client directly it is `new WebClient(token, { slackApiUrl })`. For a service on your machine, write the host with its port: `.../relay/localhost:9000/v1`. If you X-ray the repository first, the studio lists the settings your code reads that look like addresses.

This was checked against the real Slack API with no credentials: an unauthenticated `chat.postMessage` through the relay comes back as HTTP 200 with `{"ok": false, "error": "invalid_auth"}`, and "a Slack message should be posted to the orders channel" is judged a mismatch, "not delivered: Slack answered ok is false: invalid_auth". That is how Slack reports every failure ([Slack's documentation](https://docs.slack.dev/reference/methods/chat.postMessage/): "Callers should always check the value of the `ok` parameter"), which is why a message that never arrived so often goes unnoticed.

**3. Let EXPECT read the log.** Optional. Errors and stack traces are attached to what you say, and can be spoken about.

```bash
node server.js 2>&1 | tee /dev/stderr | curl -sN -T - http://localhost:3000/__expect__/log
```

**4. Anything else can report in.** A job that ran, a row that was written, an email that was queued:

```bash
curl -s http://localhost:3000/__expect__/observe -d '{"name":"email.queued","data":{"to":"asha@example.com","subject":"Welcome"}}'
```

Then "an email should be queued" and "the subject should be Welcome" are checked like anything else.

**A Slack bot, end to end**

- *Events API or slash commands.* Set the request URL in Slack to your tunnel with `/__expect__/in` in front of the path (`https://<tunnel>/__expect__/in/slack/events`), and run the tunnel to port 3000. Set `SLACK_API_URL` as above. Mention the bot in Slack, then say "the bot should reply saying order 1041 is preparing". The reply appears in Slack as usual; EXPECT has what was sent and what Slack answered.
- *Socket Mode.* Nothing arrives over HTTP, so only `SLACK_API_URL` is needed. Say what you did, "I mentioned the bot in the orders channel", and then what should follow.
- *A bot that answers later.* A bot that acknowledges at once and replies when its model has finished is waited for: until you move on, up to 45 seconds, "not sent yet" is shown as that and not as a mismatch.

Notes:

- Passwords, tokens, keys, cookies and signatures are replaced by dots before anything is stored, in bodies and in headers. Your service still receives the real ones. The exported test reads credentials from environment variables.
- A channel given as an id (`C024BE91L`) cannot be checked against a name. Say the id, or check what the message says.
- Replies sent with Slack's `respond()` go to a one-time address Slack hands out, not through the base URL, so the relay does not see them. A slash command's immediate answer is its HTTP response, which the gateway does see.
- The relay only accepts traffic from your machine and its private network, will not forward to EXPECT itself, and is switched off on a hosted copy.

## A page and its backend together

Record the page as usual, and point the backend's outbound URLs at the relay. The recording then holds both: "I should see order placed" is judged against the page, and "a Slack message should be posted to the orders channel" against what the backend sent because of that click. The built-in shop is set up this way, so placing an order in **Record it yourself** shows the kitchen message in the report.

## Repo X-ray

Optional. Give EXPECT a GitHub URL or a folder and it reverse-engineers the source into a map. No build and no install of the scanned code; a public repository is read from its tarball in memory.

What it reads:

- **Pages.** Elements and their test ids, the text users see, the lines that change the page, client-side routes and requests (HTML, JSX/TSX, Vue, Svelte, JS/TS and common template formats).
- **Backends.** Routes from Express, Fastify, Koa, Hono, NestJS, Next.js, Flask, FastAPI, Django, Rails, Laravel, Spring, ASP.NET, Go (net/http, gin, echo, chi) and hand-rolled routers, with the prefix a router is declared or mounted under. Chat-bot handlers (commands, events, actions, messages) count as routes.
- **Integrations.** The other services the code calls, by client library (Slack, Stripe, Twilio, SendGrid, and others), by URL, or by a path under a base URL held in a setting; the environment variables it reads; its log statements.

It is used for three things:

1. **Suspect code.** A mismatch about an element leads to the line that sets it and the function that computes it. In a service: the handler that answered the request, the line that sets the field, where the call to the other service is made, and where the text or the channel that was sent is written. An error with a stack trace (JavaScript, Python, Go, Java, Ruby, PHP) leads to its line. A comment that states the intent is quoted next to the code that contradicts it.
2. **Naming.** Names from the source become extra names for what is on the page (the count badge is also "cart"), so a loosely worded phrase lands on the right element. With a Wispr Flow API key, the same vocabulary is sent as context for transcription.
3. **Getting started.** The routes it found are offered as requests to send, and the settings that hold other services' addresses are listed with what to set them to.

It was tried on public repositories it had never seen, and its answer compared with a plain count of the route declarations in each. In FastAPI's full-stack template it found all 23 endpoints, with their router prefixes (`PUT /items/{id}`, `PATCH /users/me/password`). In the RealWorld Express example it found all 19. In Slack's Bolt starter apps for JavaScript and Python it found the message and action handlers, and the line where each one replies.

The demo shop's source is scanned at start-up, which is why both demos' reports have suspect code with no setup.

## What comes out

- **A GitHub issue** in Markdown: title, a Said / Expected / Seen table, numbered steps with each sentence placed after the step it was said about, failed requests and errors, the suspect code, and the failing test. For a service it adds the calls the service made, with what was sent and answered, and `curl` commands to reproduce. One button opens a prefilled new issue on a repository you name.
- **A test.** For a page, a Playwright test: each step uses the most stable locator recorded for that element, and each sentence is a soft assertion labelled with your words, so one run reports every mismatch.

  ```ts
  // Said: "I expect the cart count to be two."
  //   when recorded: "Cart count" badge shows 1  [MISMATCH]
  await soft(page.getByTestId('cart-count'), 'Said: "I expect the cart count to be two."').toHaveText(/…2…/);
  ```

  For a service, a test that needs no browser:

  ```ts
  const r2 = await request.fetch(BASE + '/api/users/2', { method: 'GET' });
  const body2 = await bodyOf(r2);
  // Said: "the role should be admin"
  //   when recorded: "role" says "editor"  [MISMATCH]
  soft(text(body2?.role), 'Said: "the role should be admin"').toMatch(/^\s*admin\s*$/i);
  ```

  What a client cannot see (the calls behind a response) is kept in the test as a comment that says so, not as an assertion that would pass for the wrong reason.
- **The recording** as JSON.
- **Re-run.** EXPECT repeats the steps, or sends the requests again, and checks the same sentences, then shows before and after side by side.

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
      you speak                 you click, type, navigate          you send requests
          │                                │                               │
  Wispr Flow dictation      recorder inside the page          gateway in front of the service
          │               actions · snapshots · requests      requests · responses · timing
          │                                │                               │
          │                                │                  relay behind the service
          │                                │                  calls to Slack, Stripe, ... · logs
          ▼                                ▼                               ▼
    ┌───────────┐  expectations  ┌───────────────────────────────────────────────┐
    │  parser   │ ─────────────▶ │            timeline of the session            │
    └───────────┘                └───────────────────────────────────────────────┘
                                                  │
                    which action each sentence is about,
                    and the moment things had settled
                                                  ▼
                                           ┌────────────┐      ┌─────────────┐
                                           │  verdicts  │ ◀─── │  repo X-ray │
                                           └────────────┘      └─────────────┘
                                                  │
                         report · GitHub issue · test · re-run
```

- **One engine for both.** A JSON response is described the way a page is: named fields, lists and items. "The second user's role should be editor" is resolved and judged by the code that handles "the second row's status". What is specific to a service is small: what a status means, that a 200 can say it failed, that a message counts only if the other side took it.
- **The engine is deterministic.** Parsing, finding what a phrase names, and judging are rules, not a model. The same recording always gives the same report, and it works offline. The engine has no dependencies and also runs in the browser, which is how the side panel previews a sentence as you type.
- **Timing is part of the answer.** A sentence is judged against the page after it settled following the action it is about, and before your next action. A toast that came and went while you were still talking counts as shown. For a service, the calls it makes count until you move on, so a reply that comes five seconds after the acknowledgement is still the reply.
- **The recorders only observe.** The one in the page listens passively and never changes the page beyond its own small overlay. The gateway and the relay pass traffic on untouched. Recordings stay on your machine, in `./data` or the Docker volume.

## Tests

```bash
npm install          # development only: Playwright
npm test             # 142 unit tests, about 35 seconds
npm run test:e2e     # 22 browser tests in your installed Chrome, about 4 minutes
npm run corpus       # the sentence corpus on its own, with a breakdown
```

- **A corpus of 30,543 sentences**, each with a hand-checked right answer, judged against recordings of software EXPECT was not written for: four web apps and the demo shop recorded in a browser, and a REST backend and a chat bot (with a chat service and a payment provider behind it) recorded on the wire. Every one must be judged correctly. The same sentences are run again wrapped in spoken filler ("okay so ... right").
- **It must never be confidently wrong.** A separate suite feeds the engine thousands of generated sentences and damaged recordings: it must never throw, and never give a sentence and its opposite the same verdict.
- The parser is pinned by a table of 200 sentences, each reviewed by hand. The evaluator, the X-ray, and the server, proxy, gateway and relay (over real HTTP) have their own suites, including that no secret sent through EXPECT reaches disk.
- The browser tests drive the real studio and recorder: both demos and their re-runs, dictation arriving as a paste, the proxy with cookies, the one-line snippet, a service recorded from the studio, a page and its backend in one recording, and the Wispr Flow API path against a stand-in server with Chrome's fake microphone.
- The exported tests are themselves run: each must fail where "said" did not match "seen", naming the sentence, and pass once the bug is fixed.
- All nine bugs seeded in the demo shop (see `demo-shop/BUGS.md`) are caught and confirmed gone on the fixed build.

## Limits

- The parser is rule-based. It reads many phrasings, not all. What it cannot read becomes a note rather than a guess.
- It checks behaviour and content, not colours, layout or animation.
- On a page it sees the DOM, including open shadow roots. It does not see inside cross-origin iframes or canvas-drawn interfaces.
- For a service it sees HTTP that passes through the gateway or the relay, the log it is given, and events posted to it. It does not see database queries, gRPC, or message queues unless something reports them. A response body over 256 KB, or one that is not text, is noted and not read.
- A field of a response is named by its key. "The discount should be 30" is not matched to a field called `coupon`; EXPECT says nothing matched and lists the closest names.
- EXPECT needs a server that keeps running. On a serverless host such as Vercel the main screen loads, but a recording cannot work, and the start screen says so.
- The proxy does not rewrite addresses written inside your app's code. An app that hard-codes its own origin, uses a service worker, or sends you to another site to sign in may need the one-line snippet instead.
- Voice needs Wispr Flow. On a machine without it, sentences are typed.
- Wispr Flow dictation was tested with pasted text in a real browser, which is how Flow delivers it. The Wispr Flow API path was tested against a stand-in for the API, not with a live key. The relay was tested against the real Slack API without credentials, and against stand-ins for everything else.
- The X-ray reads source text; it does not run or type-check it. Suspects are leads, ranked, not proof.

## Layout

```
engine/      parser, resolver, evaluator, the wire (responses as elements), exporters   (pure JS, no dependencies)
recorder/    the script that runs inside the app under test, and its voice overlay
server/      HTTP server, live session hub, proxy, gateway and relay, repo X-ray, optional integrations
studio/      the UI: start screen, live timeline, the service stage, report             (no framework, no build step)
demo-shop/   the app under test: a small shop and its orders API, nine seeded bugs, a fixed build
tests/       unit tests (node:test), the sentence corpus, and browser tests (Playwright)
```

## License

MIT
