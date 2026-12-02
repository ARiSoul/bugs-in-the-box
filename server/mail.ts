/** An email to send: to whom, its subject, and its body as text and as HTML. */
export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** What sends the server's emails (an account's confirmation, a new password's link). True: it went. */
export interface Mailer {
  send(m: Mail): Promise<boolean>;
}

/** By Resend's API (`RESEND_API_KEY`), from `MAIL_FROM` (an address of a domain set up there). */
export class ResendMailer implements Mailer {
  constructor(
    private readonly key: string,
    private readonly from: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(m: Mail): Promise<boolean> {
    try {
      const r = await this.fetcher('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: this.from, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
      });
      if (!r.ok) console.warn(`[mail] Resend said ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return r.ok;
    } catch (e) {
      console.warn(`[mail] Resend out of reach: ${String(e)}`);
      return false;
    }
  }
}

/** In development, with no mailer set up: the email in the server's log (its link to open by hand). */
export class LogMailer implements Mailer {
  readonly sent: Mail[] = [];

  send(m: Mail): Promise<boolean> {
    this.sent.push(m);
    console.log(`[mail] to ${m.to}: ${m.subject}\n${m.text}`);
    return Promise.resolve(true);
  }
}

/** A plain email of the game's: a line, a button with its link, and the link again for those who cannot click. */
export function mailOf(to: string, subject: string, line: string, action: string, link: string): Mail {
  const text = `${line}\n\n${action}: ${link}\n\nIf this was not you, there is nothing to do: nothing happens without this link.\n\nBugs in the Box`;
  const safe = link.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const html =
    `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:480px;margin:auto;padding:24px;background:#16110e;color:#f6efdf">` +
    `<h2 style="color:#ffb547;margin:0 0 12px">Bugs in the Box</h2><p>${line}</p>` +
    `<p style="margin:24px 0"><a href="${safe}" style="background:#ffb547;color:#1b1206;padding:12px 20px;text-decoration:none;font-weight:700">${action}</a></p>` +
    `<p style="color:#c2bbac;font-size:13px">Or open this link: ${safe}</p>` +
    `<p style="color:#c2bbac;font-size:13px">If this was not you, there is nothing to do: nothing happens without this link.</p></div>`;
  return { to, subject, text, html };
}
