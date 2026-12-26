// Webhook receivers as the renderer sees and edits them.
//
// A receiver's URL is a credential (Slack, Discord and Telegram embed their
// token in it) and a generic receiver may have a signing secret. The
// renderer edits everything else and sees a short hint of the URL. When it
// saves, a blank URL or an absent secret on a receiver that already exists
// keeps the saved value; a new receiver must carry a URL.

export interface RendererWebhook {
  id: string;
  name: string;
  kind: string;
  url: string; // always '' going to the renderer
  url_hint: string;
  has_secret: boolean;
  telegram_chat_id?: string;
  filter: unknown;
}

type Saved = Record<string, unknown> & { id: string; url: string };

const KINDS = new Set(['generic', 'slack', 'discord', 'telegram']);
const MAX_RECEIVERS = 50;

function parseSaved(raw: string | null): Saved[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter(
      (c): c is Saved =>
        !!c && typeof c === 'object' &&
        typeof (c as Saved).id === 'string' &&
        typeof (c as Saved).url === 'string',
    );
  } catch {
    return [];
  }
}

/** "hooks.slack.com …x9Qz": the host and the last four characters. */
export function urlHint(url: string): string {
  let host = '';
  try {
    host = new URL(url).host;
  } catch {
    /* keep empty */
  }
  const tail = url.length > 8 ? url.slice(-4) : '';
  return [host, tail ? `…${tail}` : ''].filter(Boolean).join(' ');
}

export function listWebhooksForRenderer(raw: string | null): RendererWebhook[] {
  return parseSaved(raw).map((c) => {
    const out: RendererWebhook = {
      id: c.id,
      name: typeof c.name === 'string' ? c.name : '',
      kind: typeof c.kind === 'string' ? c.kind : 'generic',
      url: '',
      url_hint: urlHint(c.url),
      has_secret: typeof c.secret === 'string' && c.secret.length > 0,
      filter: c.filter,
    };
    if (typeof c.telegram_chat_id === 'string') out.telegram_chat_id = c.telegram_chat_id;
    return out;
  });
}

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined;
}

/**
 * The list to save, from what the renderer sent. Throws with a plain message
 * when a receiver is invalid; nothing is saved then.
 */
export function mergeWebhooksFromRenderer(savedRaw: string | null, incoming: unknown): Saved[] {
  if (!Array.isArray(incoming) || incoming.length > MAX_RECEIVERS) {
    throw new Error('Webhook list is not valid.');
  }
  const saved = new Map(parseSaved(savedRaw).map((c) => [c.id, c]));
  const out: Saved[] = [];
  const seen = new Set<string>();
  for (const raw of incoming) {
    if (!raw || typeof raw !== 'object') throw new Error('Webhook list is not valid.');
    const c = raw as Record<string, unknown>;
    const id = str(c.id, 64);
    if (!id || seen.has(id)) throw new Error('Webhook list is not valid.');
    seen.add(id);
    const kind = str(c.kind, 16) ?? 'generic';
    if (!KINDS.has(kind)) throw new Error('Webhook kind is not valid.');
    const prev = saved.get(id);
    const url = str(c.url, 2048) ?? prev?.url;
    if (!url) throw new Error('Each webhook needs a URL.');
    if (!/^https?:\/\//i.test(url)) throw new Error('URL must start with http:// or https://');
    const entry: Saved = {
      id,
      name: str(c.name, 200) ?? 'Untitled webhook',
      kind,
      url,
      filter: c.filter ?? prev?.filter ?? { stances: [], min_conviction: 0 },
    };
    // secret: a string sets it, '' clears it, absent keeps the saved one,
    // but only while the URL is unchanged: a saved signing secret is never
    // carried over to a different address.
    if (typeof c.secret === 'string') {
      if (c.secret.trim()) entry.secret = c.secret.trim().slice(0, 512);
    } else if (typeof prev?.secret === 'string' && prev.secret && url === prev.url) {
      entry.secret = prev.secret;
    }
    const chat = str(c.telegram_chat_id, 64);
    if (chat) entry.telegram_chat_id = chat;
    if (kind === 'telegram' && !entry.telegram_chat_id) {
      throw new Error('Chat ID is required for Telegram.');
    }
    out.push(entry);
  }
  return out;
}
