import { PASSWORD_WAS_RESET } from '../net/admin';
import { SPECIES } from '../game/species';
import type { AccountClient, Me } from '../net/account';
import { BUG_NAME_RULE, PASSWORD_LEAST, TEAM_MOST } from '../net/accounts';

/** The names the player gives the bugs of each species, kept on this device (and, signed in, on their account). */
export interface TeamNames {
  get(): Readonly<Record<string, readonly string[]>>;
  set(teams: Record<string, string[]>): void;
}

const PLURAL: Readonly<Record<string, string>> = { ant: 'Ants', spider: 'Spiders', cockroach: 'Cockroaches', bee: 'Bees' };

/** What the tab shows, signed out: signing in, making an account, asking for a new password, setting it (from a link). */
type Mode = 'signin' | 'create' | 'forgot' | 'reset';

/** What `fill` draws: the names under the account (the Account page), or the form alone on a mode (the gate). */
export interface AccountView {
  readonly names?: boolean;
  readonly mode?: 'signin' | 'create';
}

/**
 * The account, on the online side (the hub's Account page, and the gate's forms). Signed out: sign in, or make an
 * account (a name, an email, a password: each its own form, as browsers want, so a password manager fills one in and
 * offers a strong new one for the other), or ask for a new password; signed in: who it is, whether its email is
 * confirmed, a way out. Under it, on the Account page, the names the player gives the bugs of each creature (kept here,
 * and on the account when signed in: the account's win).
 */
export class AccountPane {
  private me: Me | null = null;
  private said = '';
  private mode: Mode = 'signin';
  /** A link's token the game came back with (`#confirm=`, `#reset=`), to use. */
  private link: { kind: 'confirm' | 'reset'; token: string } | null = null;

  constructor(
    private readonly client: AccountClient,
    private readonly names: TeamNames,
    /** Where links and Discord send the player back to (this page, without its end). */
    private readonly back: () => string,
    /** Told who is signed in, each time it is known anew (null: nobody). */
    private readonly changed: (me: Me | null) => void = () => {},
    /** A sign-in that leaves the page (Discord) is about to begin. */
    private readonly leaving: () => void = () => {},
  ) {}

  /** What the last `fill` asked for (its later redraws keep it). */
  private view: AccountView = { names: true };

  /** Who is signed in now (null: nobody, or not known yet). */
  get who(): Me | null {
    return this.me;
  }

  /** The game came back from an email's link: confirm the email, or set a new password, when the tab is next drawn. */
  fromLink(kind: 'confirm' | 'reset', token: string): void {
    this.link = { kind, token };
    if (kind === 'reset') this.mode = 'reset';
  }

  /** Nobody is signed in any more (the session ended, or the player left the account). */
  forget(): void {
    this.me = null;
    this.mode = 'signin';
    this.said = '';
  }

  /** Draw it into `pane` (asking the server who is signed in, first). */
  fill(pane: HTMLElement, view: AccountView = { names: true }): void {
    this.view = view;
    if (view.mode && this.mode !== 'reset') this.mode = view.mode;
    this.fillAgain(pane);
  }

  private fillAgain(pane: HTMLElement): void {
    const l = this.link;
    if (l?.kind === 'confirm') {
      this.link = null;
      this.said = 'Confirming your email…';
      void this.client.confirm(l.token).then((r) => {
        this.said = r.ok ? 'Your email is confirmed. Thank you!' : r.why;
        this.fillAgain(pane);
      });
    }
    this.draw(pane);
    if (!this.client.signedIn) return;
    void this.client.me().then((r) => {
      this.me = r.ok ? r.value : null;
      this.changed(this.me);
      if (!r.ok) this.said = r.why;
      // (the account's names win where it has some; else this device's go up to it)
      if (r.ok) {
        const kept = r.value.profile.teams;
        if (Object.keys(kept).length > 0) this.names.set(Object.fromEntries(Object.entries(kept).map(([k, v]) => [k, [...v]])));
        else if (Object.keys(this.names.get()).length > 0) void this.client.saveTeams(this.names.get());
      }
      this.draw(pane);
    });
  }

  private draw(pane: HTMLElement): void {
    pane.replaceChildren();
    const top = document.createElement('div');
    top.className = 'account-top';
    if (this.me && this.mode !== 'reset') this.signedIn(top, pane, this.me);
    else top.append(this.form(pane));
    pane.append(top);
    if (this.view.names !== false)
      pane.append(
        namesBox(this.names, (teams, out) => {
          if (this.me) void this.client.saveTeams(teams).then((r) => (out.textContent = r.ok ? 'Kept, on your account too.' : `Kept here; the account: ${r.why}`));
        }),
      );
  }

  private signedIn(top: HTMLElement, pane: HTMLElement, me: Me): void {
    const u = me.user;
    top.innerHTML = `<p class="settings-note">Signed in as <b>${escape(u.name)}</b>${u.discord ? ' (with Discord)' : u.email ? ` · ${escape(u.email)}` : ''}. Your bugs' names are kept on your account.</p>`;
    if (!u.confirmed && u.email) {
      const p = document.createElement('p');
      p.className = 'account-why';
      p.textContent = 'Your email is not confirmed yet: open the link we sent you. Till then your account is not in the rankings.';
      const again = button('Send the link again', 'settings-small');
      again.addEventListener('click', () => {
        void this.client.confirmAgain(this.back()).then((r) => {
          this.said = r.ok ? `Sent to ${u.email}.` : r.why;
          this.draw(pane);
        });
      });
      top.append(p, again);
    }
    if (me.ban) {
      const p = document.createElement('p');
      p.className = 'account-why';
      p.textContent = `This account cannot play online${me.ban.until === null ? '' : ` until ${new Date(me.ban.until).toISOString().slice(0, 10)}`}: ${me.ban.reason}`;
      top.append(p);
    }
    const gone = (text: string): void => {
      this.me = null;
      this.changed(null);
      this.said = text;
      this.mode = 'signin';
      this.draw(pane);
    };
    const out = button('Sign out', 'settings-small');
    out.addEventListener('click', () => void this.client.signOut().then(() => gone('')));
    // (every session of the account, on every device: §11.1)
    const all = button('Sign out everywhere', 'settings-small');
    all.title = 'On every device where this account is signed in';
    all.addEventListener('click', () => void this.client.signOutAll().then(() => gone('Signed out everywhere.')));
    const row = document.createElement('div');
    row.className = 'account-row';
    row.append(out, all);
    top.append(row, said(this.said), this.dataBox(u, gone));
  }

  /** "Your data" (§11.7): what the server keeps, as a file; and the account deleted, asked with its password again. */
  private dataBox(u: Me['user'], gone: (text: string) => void): HTMLElement {
    const box = document.createElement('details');
    box.className = 'account-data';
    const head = document.createElement('summary');
    head.textContent = 'Your data';
    const why = said('');
    const get = button('Download my data', 'settings-small');
    get.addEventListener('click', () => {
      why.textContent = 'Asking the server…';
      void this.client.exportData().then((r) => {
        if (!r.ok) return void (why.textContent = r.why);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(r.value, null, 2)], { type: 'application/json' }));
        a.download = 'bugs-in-the-box-my-data.json';
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
        why.textContent = 'Saved as bugs-in-the-box-my-data.json.';
      });
    });
    const form = document.createElement('form');
    form.className = 'account-form account-delete';
    const label = document.createElement('label');
    const span = document.createElement('span');
    span.textContent = u.discord ? 'Your account name, to confirm' : 'Your password, to confirm';
    const input = document.createElement('input');
    input.name = u.discord ? 'confirm-name' : 'password';
    input.type = u.discord ? 'text' : 'password';
    input.autocomplete = u.discord ? 'off' : 'current-password';
    input.maxLength = 128;
    input.spellcheck = false;
    label.append(span, input);
    const go = button('Delete my account', 'settings-small account-danger');
    go.type = 'submit';
    form.append(label, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (input.value === '') return void (why.textContent = u.discord ? 'Type your account name.' : 'Type your password.');
      why.textContent = 'Deleting your account…';
      void this.client.deleteAccount(u.discord ? { name: input.value } : { password: input.value }).then((r) => {
        if (r.ok) gone('Your account is deleted.');
        else why.textContent = r.why;
      });
    });
    box.append(
      head,
      note('Everything the server keeps about your account, as a file.'),
      get,
      note('Delete your account: your email, your password, your profile, your progress, your friends and your ratings go at once. The matches you played stay in the other players’ histories, under “Deleted player”. This cannot be undone.'),
      form,
      why,
    );
    return box;
  }

  /** The form for the mode: its fields marked as browsers and password managers read them. */
  private form(pane: HTMLElement): HTMLElement {
    const box = document.createElement('div');
    const tabs = document.createElement('div');
    tabs.className = 'settings-choice account-modes';
    for (const [m, label] of [['signin', 'Sign in'], ['create', 'Create account']] as const) {
      const b = button(label, this.mode === m ? 'on' : '');
      b.addEventListener('click', () => {
        this.mode = m;
        this.said = '';
        this.draw(pane);
      });
      tabs.append(b);
    }
    if (this.mode !== 'reset' && !this.view.mode) box.append(tabs);
    const form = document.createElement('form');
    form.className = 'account-form';
    const field = (label: string, name: string, type: string, complete: string, extra = ''): string =>
      `<label><span>${label}</span><input name="${name}" type="${type}" autocomplete="${complete}" spellcheck="false" ${extra} /></label>`;
    const why = said(this.said);
    const row = document.createElement('div');
    row.className = 'account-row';
    const go = button('', 'account-go');
    go.type = 'submit';
    row.append(go);
    const val = (n: string): string => (form.querySelector(`input[name=${n}]`) as HTMLInputElement | null)?.value ?? '';
    const after = (r: { ok: true; value: Me | null } | { ok: false; why: string }, done: string): void => {
      if (r.ok && !r.value) {
        // (an account asked for, and no session: the email says why, and what to do)
        this.mode = 'signin';
        this.said = done;
        this.draw(pane);
      } else if (r.ok) {
        this.me = r.value;
        this.mode = 'signin';
        this.said = done;
        this.fillAgain(pane);
      } else if (r.why === PASSWORD_WAS_RESET) {
        // (an admin reset the password: on to the form that sends the link to the account's own email; the server
        // never says which email that is)
        this.mode = 'forgot';
        this.said = 'Your password was reset by the game’s support, and you were signed out everywhere. Type your account’s email: we send it a link to set a new password.';
        this.draw(pane);
      } else why.textContent = r.why;
    };
    if (this.mode === 'signin') {
      box.prepend(note('An account keeps your online progress and your bugs’ names, and puts you in the rankings.'));
      form.innerHTML = field('Name', 'username', 'text', 'username', 'maxlength="20"') + field('Password', 'password', 'password', 'current-password', 'maxlength="128"');
      go.textContent = 'Sign in';
      const forgot = button('Forgot your password?', 'account-link');
      forgot.addEventListener('click', () => {
        this.mode = 'forgot';
        this.said = '';
        this.draw(pane);
      });
      row.append(forgot);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        why.textContent = 'Signing in…';
        void this.client.signIn(val('username'), val('password')).then((r) => after(r, ''));
      });
    } else if (this.mode === 'create') {
      box.prepend(note('We send a link to your email to confirm it is yours: it also lets you set a new password if you forget it. Nobody else sees it.'));
      form.innerHTML =
        field('Name', 'username', 'text', 'username', 'maxlength="20"') +
        field('Email', 'email', 'email', 'email', 'maxlength="254"') +
        field('Password', 'password', 'password', 'new-password', `minlength="${PASSWORD_LEAST}" maxlength="128" passwordrules="minlength: ${PASSWORD_LEAST};"`);
      go.textContent = 'Create account';
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        why.textContent = 'Making your account…';
        void this.client.signUp(val('username'), val('email'), val('password'), this.back()).then((r) => after(r, 'Check your email to confirm your account.'));
      });
    } else if (this.mode === 'forgot') {
      box.prepend(note('Your account’s email: we send it a link to set a new password, good for an hour.'));
      form.innerHTML = field('Email', 'email', 'email', 'email', 'maxlength="254"');
      go.textContent = 'Send me the link';
      const backTo = button('Back to signing in', 'account-link');
      backTo.addEventListener('click', () => {
        this.mode = 'signin';
        this.said = '';
        this.draw(pane);
      });
      row.append(backTo);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        why.textContent = 'Sending…';
        void this.client.forgot(val('email'), this.back()).then((r) => (why.textContent = r.ok ? 'If that email has an account, the link is on its way.' : r.why));
      });
    } else {
      box.prepend(note('Your new password: from now on, it is the only one, and you are signed out everywhere else.'));
      form.innerHTML = field('New password', 'password', 'password', 'new-password', `minlength="${PASSWORD_LEAST}" maxlength="128"`);
      go.textContent = 'Keep this password';
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const token = this.link?.kind === 'reset' ? this.link.token : '';
        why.textContent = 'Keeping it…';
        void this.client.reset(token, val('password')).then((r) => {
          if (r.ok) this.link = null;
          after(r, 'Your new password is kept, and you are signed in.');
        });
      });
    }
    form.append(row, why);
    box.append(form);
    if (this.mode === 'signin' || this.mode === 'create') {
      const discord = button('Sign in with Discord', 'account-discord');
      discord.addEventListener('click', () => {
        this.leaving();
        location.href = this.client.discordUrl(this.back());
      });
      // (only where the server signs in with Discord)
      discord.hidden = true;
      void this.client.hasDiscord().then((on) => (discord.hidden = !on));
      row.append(discord);
    }
    return box;
  }

}

/**
 * A row a creature: a box for each of its bugs' names (empty: the species and a number). They are kept on this device
 * (`names`); `saved` is told when they are, with the line that says so (the account's page keeps them there too).
 */
export function namesBox(names: TeamNames, saved: (teams: Record<string, string[]>, out: HTMLElement) => void = () => {}): HTMLElement {
  const box = document.createElement('div');
  box.className = 'account-names';
  box.innerHTML = '<h4>Your bugs’ names</h4>';
  const kept = names.get();
  const inputs: Record<string, HTMLInputElement[]> = {};
  for (const s of SPECIES) {
    const row = document.createElement('div');
    row.className = 'account-team';
    row.innerHTML = `<b>${PLURAL[s.id] ?? s.id}</b>`;
    inputs[s.id] = [];
    for (let i = 0; i < TEAM_MOST; i++) {
      const input = document.createElement('input');
      input.maxLength = 16;
      input.placeholder = `${s.id} ${i + 1}`;
      input.value = kept[s.id]?.[i] ?? '';
      input.spellcheck = false;
      input.autocomplete = 'off';
      row.append(input);
      inputs[s.id].push(input);
    }
    box.append(row);
  }
  const save = button('Keep these names', 'settings-small');
  const out = said('');
  save.addEventListener('click', () => {
    const teams: Record<string, string[]> = {};
    for (const [k, list] of Object.entries(inputs)) {
      const v = list.map((i) => i.value.trim());
      const bad = v.find((n) => n !== '' && !BUG_NAME_RULE.test(n));
      if (bad !== undefined) {
        out.textContent = `"${bad}": up to 16 letters or digits`;
        return;
      }
      while (v.length > 0 && v[v.length - 1] === '') v.pop();
      if (v.length > 0) teams[k] = v;
    }
    names.set(teams);
    out.textContent = 'Kept.';
    saved(teams, out);
  });
  const end = document.createElement('div');
  end.className = 'account-row';
  end.append(save, out);
  box.append(end);
  return box;
}

function button(text: string, cls: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.className = cls;
  return b;
}

function note(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'settings-note';
  p.textContent = text;
  return p;
}

function said(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'account-why';
  p.textContent = text;
  return p;
}

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
