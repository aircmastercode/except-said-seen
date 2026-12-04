// What well-known services call the things a backend sends them.
//
// A tester says "a Slack message should be posted to the orders channel". On the wire that is
// POST https://slack.com/api/chat.postMessage with a `channel` and a `text`. This table is the
// bridge: for a host and a path it says what the call is in plain words, which field carries
// the words a person will read, and which field says where it goes.
//
// It is data, not logic, and deliberately small. A call that is not listed is still recorded
// and still answers to the words in its own host and path ("stripe", "charges", "send mail").

const S = (id, name, hosts, calls = [], aka = '') => ({ id, name, hosts, calls, aka });
const C = (path, noun, o = {}) => ({ path, noun, aka: o.aka || '', text: o.text || [], to: o.to || [], message: Boolean(o.message), minor: o.minor || [] });
// Payment providers take amounts in the smallest unit of the currency: 30000 is ₹300.00.
const MINOR = ['amount', 'amount_refunded', 'amount_captured', 'amount_due', 'unit_amount'];

export const SERVICES = [
  // (An incoming webhook has a host of its own; it is listed before the rest of slack.com.)
  S('slack-webhook', 'Slack', /^hooks\.slack\.com$/i, [
    C(/^\/(?:services|workflows|triggers)\//, 'message', { message: true, aka: 'message webhook notification alert post', text: ['text', 'attachments[0].text', 'blocks[0].text.text'], to: ['channel'] })
  ]),
  S('slack', 'Slack', /(?:^|\.)slack\.com$/i, [
    C(/chat\.(?:postMessage|postEphemeral|scheduleMessage|meMessage)$/, 'message', { message: true, aka: 'message reply post notification alert dm', text: ['text', 'attachments[0].text', 'attachments[0].fallback', 'blocks[0].text.text'], to: ['channel'] }),
    C(/chat\.update$/, 'message update', { message: true, aka: 'update edit updated message', text: ['text', 'blocks[0].text.text'], to: ['channel'] }),
    C(/chat\.delete$/, 'message deletion', { aka: 'delete deletion remove', to: ['channel'] }),
    C(/reactions\.add$/, 'reaction', { aka: 'reaction emoji react', text: ['name'], to: ['channel'] }),
    C(/views\.(?:open|push|update|publish)$/, 'modal', { aka: 'modal view dialog home tab', text: ['view.title.text'] }),
    C(/files\.(?:upload|uploadV2|completeUploadExternal|getUploadURLExternal)$/, 'file upload', { aka: 'file upload attachment', text: ['title', 'filename', 'initial_comment'], to: ['channels', 'channel_id'] }),
    C(/conversations\.(?:open|create|invite|join|kick|archive)$/, 'conversation', { aka: 'conversation channel dm' }),
    C(/users\.(?:info|lookupByEmail|list)$/, 'user lookup', { aka: 'user lookup profile' })
  ], 'slack workspace'),
  S('discord', 'Discord', /(?:^|\.)discord(?:app)?\.com$/i, [
    C(/\/webhooks\/|\/channels\/[^/]+\/messages$/, 'message', { message: true, aka: 'message webhook notification post', text: ['content', 'embeds[0].description', 'embeds[0].title'] })
  ]),
  S('telegram', 'Telegram', /^api\.telegram\.org$/i, [
    C(/\/sendMessage$/, 'message', { message: true, aka: 'message notification reply', text: ['text'], to: ['chat_id'] }),
    C(/\/send(?:Photo|Document|Audio|Video)$/, 'attachment', { aka: 'photo document file attachment', text: ['caption'], to: ['chat_id'] })
  ]),
  S('teams', 'Microsoft Teams', /(?:^|\.)webhook\.office\.com$|(?:^|\.)logic\.azure\.com$/i, [
    C(/./, 'message', { message: true, aka: 'message card notification teams', text: ['text', 'title', 'summary'] })
  ], 'teams'),
  S('whatsapp', 'WhatsApp', /^graph\.facebook\.com$/i, [
    C(/\/messages$/, 'message', { message: true, aka: 'message whatsapp', text: ['text.body'], to: ['to'] })
  ]),
  S('twilio', 'Twilio', /(?:^|\.)twilio\.com$/i, [
    C(/\/Messages(?:\.json)?$/, 'SMS', { message: true, aka: 'sms text message', text: ['Body'], to: ['To'] }),
    C(/\/Calls(?:\.json)?$/, 'phone call', { aka: 'call phone voice', to: ['To'] })
  ]),
  S('sendgrid', 'SendGrid', /^api\.sendgrid\.com$/i, [
    C(/\/mail\/send$/, 'email', { message: true, aka: 'email mail', text: ['subject', 'content[0].value'], to: ['personalizations[0].to[0].email'] })
  ]),
  S('resend', 'Resend', /^api\.resend\.com$/i, [
    C(/\/emails$/, 'email', { message: true, aka: 'email mail', text: ['subject', 'text', 'html'], to: ['to', 'to[0]'] })
  ]),
  S('postmark', 'Postmark', /^api\.postmarkapp\.com$/i, [
    C(/\/email(?:\/batch)?$/, 'email', { message: true, aka: 'email mail', text: ['Subject', 'TextBody', 'HtmlBody'], to: ['To'] })
  ]),
  S('mailgun', 'Mailgun', /^api\.(?:eu\.)?mailgun\.net$/i, [
    C(/\/messages$/, 'email', { message: true, aka: 'email mail', text: ['subject', 'text', 'html'], to: ['to'] })
  ]),
  S('stripe', 'Stripe', /^api\.stripe\.com$/i, [
    C(/\/charges$/, 'charge', { aka: 'charge payment', minor: MINOR }),
    C(/\/payment_intents(?:\/[^/]+(?:\/confirm|\/capture)?)?$/, 'payment', { aka: 'payment intent charge', minor: MINOR }),
    C(/\/refunds$/, 'refund', { aka: 'refund', minor: MINOR }),
    C(/\/customers$/, 'customer', { aka: 'customer' }),
    C(/\/checkout\/sessions$/, 'checkout session', { aka: 'checkout session payment' }),
    C(/\/subscriptions/, 'subscription', { aka: 'subscription plan' })
  ], 'payment payments'),
  S('razorpay', 'Razorpay', /^api\.razorpay\.com$/i, [
    C(/\/orders$/, 'payment order', { aka: 'order payment', minor: MINOR }),
    C(/\/payments\/[^/]+\/capture$/, 'capture', { aka: 'capture payment', minor: MINOR }),
    C(/\/refunds?$|\/refund$/, 'refund', { aka: 'refund', minor: MINOR })
  ], 'payment payments'),
  S('github', 'GitHub', /^api\.github\.com$/i, [
    C(/\/issues\/\d+\/comments$/, 'comment', { message: true, aka: 'comment reply', text: ['body'] }),
    C(/\/issues$/, 'issue', { aka: 'issue ticket', text: ['title', 'body'] }),
    C(/\/pulls$/, 'pull request', { aka: 'pull request pr', text: ['title', 'body'] }),
    C(/\/statuses\/|\/check-runs/, 'status check', { aka: 'status check commit', text: ['description', 'state'] })
  ]),
  S('openai', 'OpenAI', /^api\.openai\.com$/i, [
    C(/\/(?:chat\/)?completions$|\/responses$/, 'completion', { aka: 'completion prompt model llm', text: ['messages[0].content', 'input', 'prompt'] })
  ], 'model llm'),
  S('anthropic', 'Anthropic', /^api\.anthropic\.com$/i, [
    C(/\/messages$/, 'completion', { aka: 'completion prompt model llm', text: ['messages[0].content'] })
  ], 'model llm'),
  S('pagerduty', 'PagerDuty', /^events\.pagerduty\.com$/i, [
    C(/\/enqueue$/, 'alert', { message: true, aka: 'alert incident page', text: ['payload.summary'] })
  ]),
  S('fcm', 'Firebase', /^fcm\.googleapis\.com$/i, [
    C(/\/messages:send$|\/fcm\/send$/, 'push notification', { message: true, aka: 'push notification', text: ['message.notification.body', 'notification.body', 'message.notification.title'], to: ['message.token', 'to'] })
  ]),
  S('jira', 'Jira', /\.atlassian\.net$/i, [
    C(/\/issue$/, 'issue', { aka: 'issue ticket', text: ['fields.summary'] }),
    C(/\/issue\/[^/]+\/comment$/, 'comment', { message: true, aka: 'comment', text: ['body'] })
  ]),
  S('notion', 'Notion', /^api\.notion\.com$/i, [C(/\/pages$/, 'page', { aka: 'page' })]),
  S('linear', 'Linear', /^api\.linear\.app$/i, [C(/\/graphql$/, 'query', { aka: 'query issue' })]),
  S('hubspot', 'HubSpot', /^api\.hubapi\.com$/i),
  S('shopify', 'Shopify', /\.myshopify\.com$/i),
  S('aws', 'AWS', /\.amazonaws\.com$/i),
  S('google', 'Google', /\.googleapis\.com$/i),
  S('supabase', 'Supabase', /\.supabase\.co$/i),
  S('algolia', 'Algolia', /\.algolia\.net$|\.algolianet\.com$/i),
  S('sentry', 'Sentry', /\.sentry\.io$/i),
  S('zapier', 'Zapier', /^hooks\.zapier\.com$/i, [C(/./, 'webhook', { aka: 'webhook zap hook' })])
];

// Calls that look the same whoever hosts them: a Slack-compatible chat server, a mail relay, a
// service that takes webhooks. Matched on the path alone.
const BY_PATH = [
  C(/\/chat\.(?:postMessage|postEphemeral)$/, 'message', { message: true, aka: 'message reply post notification alert', text: ['text', 'blocks[0].text.text'], to: ['channel'] }),
  C(/\/chat\.update$/, 'message update', { message: true, aka: 'update edit message', text: ['text'], to: ['channel'] }),
  C(/\/reactions\.add$/, 'reaction', { aka: 'reaction emoji', text: ['name'], to: ['channel'] }),
  C(/\/sendMessage$/i, 'message', { message: true, aka: 'message notification', text: ['text', 'message', 'content'], to: ['chat_id', 'to', 'channel'] }),
  C(/\/mail\/send$|\/send[-_]?e?mail$|\/emails?$/i, 'email', { message: true, aka: 'email mail', text: ['subject', 'text', 'body', 'html'], to: ['to', 'recipient'] }),
  C(/\/sms(?:\/send)?$|\/send[-_]?sms$/i, 'SMS', { message: true, aka: 'sms text message', text: ['body', 'text', 'message'], to: ['to', 'phone'] }),
  C(/\/(?:notify|notifications?|alerts?)(?:\/send)?$/i, 'notification', { message: true, aka: 'notification alert message', text: ['text', 'message', 'body', 'title'], to: ['to', 'channel', 'user', 'user_id'] }),
  C(/\/charges$/i, 'charge', { aka: 'charge payment', minor: MINOR }),
  C(/\/refunds?$/i, 'refund', { aka: 'refund', minor: MINOR }),
  C(/\/payment_intents$|\/payments$/i, 'payment', { aka: 'payment charge', minor: MINOR }),
  C(/\/(?:web)?hooks?(?:\/|$)/i, 'webhook', { aka: 'webhook hook event callback', text: ['event', 'type', 'text', 'message'] })
];

const TLD = /^(?:com|net|org|io|co|app|dev|ai|in|uk|us|eu|de|fr|jp|cloud|sh|xyz|me|info|biz|localhost|local|internal|test|example)$/;
const HOST_NOISE = /^(?:www|api|apis|app|hooks?|events?|graph|gateway|service|services|svc|prod|production|staging|stage|dev|v\d+)$/;

/** "api.stripe.com" -> "stripe"; "payments.internal" -> "payments"; "127.0.0.1:9000" -> "". */
function hostWords(host) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '');
  if (!h || /^[\d.]+$/.test(h) || h.includes(':')) return [];
  return h.split('.').filter((p) => p && !TLD.test(p) && !HOST_NOISE.test(p));
}

/** The service a host belongs to, or null. */
export function serviceOf(host) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '');
  for (const s of SERVICES) if (s.hosts.test(h)) return s;
  return null;
}

/**
 * What an outbound call is, in words.
 * @param {{ host?: string, path?: string, label?: string }} call
 * @returns {{ peer: string, noun: string, words: string[], text: string[], to: string[], message: boolean, service: string|null }}
 *   peer   how the other side is named ("Slack", "stripe", "payments")
 *   noun   what the call is ("message", "charge"), or '' when nothing is known about it
 *   words  everything the call answers to when spoken about
 */
export function describeCall(call) {
  const host = String(call.host || '');
  const path = String(call.path || '').split('?')[0];
  // A label says what the host stands for: a stub on localhost that is "slack" is Slack.
  const label = String(call.label || '').toLowerCase();
  const service = serviceOf(host) || (label ? SERVICES.find((s) => s.id === label || s.name.toLowerCase() === label) || null : null);
  const own = hostWords(host);
  const peer = service ? service.name : call.label || own.join(' ') || host.replace(/:\d+$/, '') || 'another service';
  const known = (service ? service.calls.find((c) => c.path.test(path)) : null) || BY_PATH.find((c) => c.path.test(path)) || null;
  const words = new Set();
  const add = (s) => { for (const w of String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)) if (w && !/^\d+$/.test(w) && w.length > 1) words.add(w); };
  add(peer);
  for (const w of own) add(w);
  if (service) { add(service.id); add(service.aka); }
  if (known) { add(known.noun); add(known.aka); }
  // The path's own words, minus version segments and ids.
  for (const seg of path.split('/')) if (seg && !/^v\d+$/i.test(seg) && !/^[\d-]+$/.test(seg) && !/^[0-9a-f]{12,}$/i.test(seg) && seg.length < 40) add(seg);
  return {
    peer, noun: known ? known.noun : '', words: [...words], text: known ? known.text : [], to: known ? known.to : [],
    message: Boolean(known && known.message), minor: known ? known.minor : [], service: service ? service.id : null
  };
}

/** Names a tester may use for a service, so the parser knows "it should call Slack" is about a request. */
export const SERVICE_NAMES = (() => {
  const out = new Set(['webhook', 'webhooks']);
  for (const s of SERVICES) {
    out.add(s.id.split('-')[0]);
    for (const w of s.name.toLowerCase().split(/\s+/)) if (w.length > 2 && w !== 'microsoft') out.add(w);
  }
  return [...out];
})();
