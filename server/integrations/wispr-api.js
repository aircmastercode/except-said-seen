// Optional: transcribe through the Wispr Flow API instead of the desktop app or the browser.
//
// The point of doing it server-side is context. The API accepts a list of unusual words and
// the text of the page being talked about; EXPECT fills both from the app under test (the
// X-ray vocabulary and what is on screen), so "cart badge" is not heard as "card batch".
//
// Docs: https://api-docs.wisprflow.ai/rest_api_transcribe and /request_schema
// Needs WISPR_API_KEY. Without it the caller answers "key not set" and other inputs are used.

export async function transcribe(config, { audio, language, dictionary = [], contentText } = {}) {
  if (typeof audio !== 'string' || audio.length < 64) {
    throw Object.assign(new Error('No audio was sent (expected base64-encoded 16 kHz mono WAV)'), { status: 400 });
  }
  const body = {
    audio,
    context: {
      app: { name: 'EXPECT', type: 'other' },
      dictionary_context: dictionary.slice(0, 100)
    }
  };
  if (language) body.language = [String(language).slice(0, 2).toLowerCase()];
  if (contentText) body.context.content_text = contentText;

  let res;
  try {
    res = await fetch(config.wisprApiUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.wisprApiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000)
    });
  } catch (err) {
    throw Object.assign(new Error(`Could not reach the Wispr Flow API (${err.name === 'TimeoutError' ? 'timed out' : err.message})`), { status: 502 });
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    const why = res.status === 401 || res.status === 403 ? 'the key was rejected' : `status ${res.status}`;
    throw Object.assign(new Error(`The Wispr Flow API refused the request (${why})${detail ? `: ${detail}` : ''}`), { status: 502 });
  }
  const data = await res.json().catch(() => ({}));
  return { text: String(data.text || '').trim(), language: data.detected_language || null, ms: data.total_time ?? null, engine: 'wispr-api' };
}
