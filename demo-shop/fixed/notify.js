// Tells the kitchen about a new order, in the team's chat.
//
// Where the chat service lives is configuration (CHAT_API_URL), as is the bot's token
// (CHAT_BOT_TOKEN). It speaks the same API as Slack: POST chat.postMessage.

// The channel was renamed from #kitchen-orders when the kitchen moved to one channel.
const KITCHEN_CHANNEL = '#kitchen';

/** One line for the kitchen: what was ordered, and what it comes to after any coupon. */
export function orderMessage(order) {
  const items = order.lines.map((line) => `${line.qty} × ${line.name}`).join(', ');
  return `New order #${order.id}: ${items}. Total ₹${order.total}`;
}

/**
 * Post the order to the kitchen's channel.
 * A chat service answers 200 even when it refuses a message, so the answer is checked.
 * @returns {Promise<object|null>} what the chat service answered, or null when no chat is configured
 */
export async function notifyKitchen(order, { chatUrl, token, fetchImpl = fetch } = {}) {
  if (!chatUrl) return null;
  const res = await fetchImpl(`${chatUrl}/chat.postMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ channel: KITCHEN_CHANNEL, text: orderMessage(order) }),
    signal: AbortSignal.timeout(5000)
  });
  const answer = await res.json();
  if (!res.ok || answer.ok === false) throw new Error(`the kitchen was not told about order ${order.id}: ${answer.error || res.status}`);
  return answer;
}
