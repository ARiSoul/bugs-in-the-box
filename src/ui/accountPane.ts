import { SPECIES } from '../game/species';
import type { AccountClient, Me } from '../net/account';
import { BUG_NAME_RULE, TEAM_MOST } from '../net/accounts';

/** The names the player gives the bugs of each species, kept on this device (and, signed in, on their account). */
export interface TeamNames {
  get(): Readonly<Record<string, readonly string[]>>;
  set(teams: Record<string, string[]>): void;
}

const PLURAL: Readonly<Record<string, string>> = { ant: 'Ants', spider: 'Spiders', cockroach: 'Cockroaches', bee: 'Bees' };

/**
 * The settings page's Account tab: signed out, a name and a password to sign in or make an account (or Discord);
 * signed in, who it is, and a way out. Under it, either way, the names the player gives the bugs of each creature
 * (kept here, and on the account when signed in: the account's win when it has some).
 */
export class AccountPane {
  private me: Me | null = null;
  private said = '';

  constructor(
    private readonly client: AccountClient,
    private readonly names: TeamNames,
    /** Where Discord sends the player back to (this page). */
    private readonly back: () => string,
  ) {}

  /** Who is signed in now (null: nobody, or not known yet). */
  get who(): Me | null {
    return this.me;
  }

  /** Draw it into `pane` (asking the server who is signed in, first). */
  fill(pane: HTMLElement): void {
    this.draw(pane);
    if (!this.client.signedIn) return;
    void this.client.me().then((r) => {
      this.me = r.ok ? r.value : null;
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
    if (this.me) {
      top.innerHTML = `<p class="settings-note">Signed in as <b>${escape(this.me.user.name)}</b>${this.me.user.discord ? ' (with Discord)' : ''}. Your bugs' names are kept on your account.</p>`;
      const out = button('Sign out', 'settings-small');
      out.addEventListener('click', () => {
        void this.client.signOut().then(() => {
          this.me = null;
          this.said = '';
          this.draw(pane);
        });
      });
      top.append(out);
    } else {
      top.innerHTML = `<p class="settings-note">An account keeps your progress and your bugs' names, and puts you in the rankings. Without one, they stay in this browser.</p>`;
      const form = document.createElement('form');
      form.className = 'account-form';
      form.innerHTML =
        `<label><span>Name</span><input name="name" autocomplete="username" maxlength="20" spellcheck="false" /></label>` +
        `<label><span>Password</span><input name="password" type="password" autocomplete="current-password" maxlength="128" /></label>`;
      const name = form.querySelector('input[name=name]') as HTMLInputElement;
      const pass = form.querySelector('input[name=password]') as HTMLInputElement;
      const row = document.createElement('div');
      row.className = 'account-row';
      const signIn = button('Sign in', 'account-go');
      const signUp = button('Make an account', 'settings-small');
      const discord = button('Sign in with Discord', 'account-discord');
      row.append(signIn, signUp, discord);
      const why = document.createElement('p');
      why.className = 'account-why';
      why.textContent = this.said;
      const go = (make: boolean): void => {
        why.textContent = make ? 'Making your account…' : 'Signing in…';
        void (make ? this.client.signUp(name.value, pass.value) : this.client.signIn(name.value, pass.value)).then((r) => {
          if (r.ok) {
            this.me = r.value;
            this.said = '';
            this.fill(pane);
          } else why.textContent = r.why;
        });
      };
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        go(false);
      });
      signIn.type = 'submit';
      signUp.addEventListener('click', () => go(true));
      discord.addEventListener('click', () => (location.href = this.client.discordUrl(this.back())));
      // (only where the server signs in with Discord)
      discord.hidden = true;
      void this.client.hasDiscord().then((on) => (discord.hidden = !on));
      form.append(row, why);
      top.append(form);
    }
    pane.append(top, this.namesBox());
  }

  /** A row a creature: a box for each of its bugs' names (empty: the species and a number). */
  private namesBox(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'account-names';
    box.innerHTML = '<h4>Your bugs’ names</h4>';
    const kept = this.names.get();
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
        row.append(input);
        inputs[s.id].push(input);
      }
      box.append(row);
    }
    const save = button('Keep these names', 'settings-small');
    const note = document.createElement('span');
    note.className = 'account-why';
    save.addEventListener('click', () => {
      const teams: Record<string, string[]> = {};
      for (const [k, list] of Object.entries(inputs)) {
        const v = list.map((i) => i.value.trim());
        const bad = v.find((n) => n !== '' && !BUG_NAME_RULE.test(n));
        if (bad !== undefined) {
          note.textContent = `"${bad}": up to 16 letters or digits`;
          return;
        }
        while (v.length > 0 && v[v.length - 1] === '') v.pop();
        if (v.length > 0) teams[k] = v;
      }
      this.names.set(teams);
      note.textContent = 'Kept.';
      if (this.me) void this.client.saveTeams(teams).then((r) => (note.textContent = r.ok ? 'Kept, on your account too.' : `Kept here; the account: ${r.why}`));
    });
    const end = document.createElement('div');
    end.className = 'account-row';
    end.append(save, note);
    box.append(end);
    return box;
  }
}

function button(text: string, cls: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.className = cls;
  return b;
}

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
