# Demo video script (under 3 minutes)

One take, screen recording with your voice. Everything shown is the real product running from `docker compose up`.

## Before you record

1. `docker compose up --build`, then open http://localhost:3000 in Chrome. Use a clean window at roughly 1440 × 900.
2. Delete old recordings on the start screen (the bin icon next to each) so the list is empty.
3. Wispr Flow: running, signed in, microphone allowed. Do one dry run of the dictation step below before recording. If dictated text lands in EXPECT's field but does not submit by itself, press `Enter`; everything else is the same.
4. Fallback if dictation misbehaves on the day: **Run the guided demo** plays the same flow by itself, and you narrate over it.
5. Values you will need: coupon `CHAI10`; PIN code `110001` (outside the delivery area, so the server rejects the order).

## Script

| Time | On screen | Say |
|---|---|---|
| 0:00 | Start screen of EXPECT. | "When you report a bug, the thing that gets lost is what you expected. You only really know it in the moment, and in that moment your hands are busy reproducing. Your voice isn't. This is EXPECT: Said, not equal to, Seen." |
| 0:15 | Click **Record it yourself**. The shop opens on the left, the timeline on the right. | "This is a small shop with real bugs in it. I'll use it like a tester would, and just say what I expect as I go. I'm dictating with Wispr Flow." |
| 0:25 | Click **Add to cart** on Masala Chai twice. Tap `Ctrl`, dictate. | *Dictate:* "I expect the cart count to be two." Then: "It heard me, checked the page, and it's a mismatch: the badge says one." |
| 0:45 | Click the cart icon. Tap `Ctrl`, dictate. | *Dictate:* "The total should be 300 rupees." Then: "That one is right, and it says so." |
| 0:58 | Type `CHAI10`, click **Apply**. Tap `Ctrl`, dictate. | *Dictate:* "Now the total should be 270 rupees." Then: "Ten percent off three hundred. The app says two ninety." |
| 1:12 | Click **Checkout**. Tap `Ctrl`, dictate. | *Dictate:* "The place order button should be disabled." Then: "Empty form, and the button is live." |
| 1:24 | Fill the form (any name, email, address; PIN `110001`). Click **Place order**. Tap `Ctrl`, dictate. | *Dictate:* "I expect an error, not success." Then: "The server refused this order. The page says order placed." |
| 1:40 | Click **Stop and build the report**. Scroll slowly through the first two cards. | "Here's the report. It wrote the title for me. For each mismatch: what I said, what it saw, the request that failed, and the suspect code. This is the shop's own source: the badge counts lines, not quantities." |
| 2:05 | Scroll to **Take it with you**. Click the **Playwright test** tab. | "And this is the part I like most. Every sentence I said is now an assertion in a real Playwright test, with my words as the failure message. There's also a ready GitHub issue." |
| 2:20 | Scroll up, click **Re-run against the fixed build**. Let it run; the comparison table appears. | "Say a developer ships a fix. One click replays my steps and my sentences against the new build. Five mismatches, five fixed." |
| 2:40 | Go back to the start screen. Point at **Test your own app** and **X-ray a repository**. | "It works on your own app: paste a URL, or add one script tag. Point it at a repo and it tells you which lines to look at. No model decides any of this, so it runs with no API keys at all." |
| 2:52 | Start screen, the big title. | "Said, not equal to, Seen. `docker compose up`, and try it." |

## Optional extras, if you have seconds to spare

- After the first mismatch, hover the verdict in the timeline: the badge lights up in the app.
- Say one in Hinglish: "cart count do hona chahiye". It is read the same way.
- Say "this should say two" while hovering the badge, to show that "this" follows the pointer.
- Show the report of a recording made on another site (see the README) to make the "any app" point visually.
