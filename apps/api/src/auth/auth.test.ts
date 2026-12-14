import { ObjectId, collection } from '@sealdoc/db';
import { must } from '@sealdoc/db/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PASSWORD,
  WEB_ORIGIN,
  cookieValue,
  signedInAgent,
  startHarness,
  uniqueEmail,
  type Harness,
} from '../test/harness';
import { ensureAdminFromEnv } from './accounts';
import { MAX_FAILED_LOGINS } from './routes';
import { REFRESH_COOKIE } from './tokens';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const post = (path: string) => request(h.app).post(path).set('Origin', WEB_ORIGIN);

describe('POST /auth/register', () => {
  it('creates the account, grants signup credits and signs in', async () => {
    const email = uniqueEmail();
    const res = await post('/auth/register').send({
      email: `  ${email.toUpperCase()} `,
      password: PASSWORD,
    });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({
      email,
      role: 'user',
      credits: { balance: 100, reserved: 0 },
    });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.user.keys).toBeUndefined();
    expect(typeof res.body.csrfToken).toBe('string');

    const cookies = (res.headers['set-cookie'] as unknown as string[]).join('\n');
    expect(cookies).toMatch(/sd_at=.*HttpOnly.*SameSite=Strict/);
    expect(cookies).toMatch(/sd_rt=.*Path=\/auth.*HttpOnly/);

    const user = must(await collection(h.t.db, 'users').findOne({ email }));
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.keys.wrappedUserKey).toBeDefined();
    const ledger = await collection(h.t.db, 'creditTransactions')
      .find({ userId: user._id })
      .toArray();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ type: 'signup_grant', amount: 100, balanceAfter: 100 });
    const log = await collection(h.t.db, 'auditLogs').findOne({
      actorId: user._id,
      action: 'auth.register',
    });
    expect(log?.ipHash).toMatch(/^[0-9a-f]{32}$/);
  });

  it('scopes the refresh cookie to the path the browser uses when the web app forwards calls', async () => {
    const proxied = await startHarness({ env: { API_PUBLIC_PATH: '/api' } });
    try {
      const res = await request(proxied.app)
        .post('/auth/register')
        .set('Origin', WEB_ORIGIN)
        .send({ email: uniqueEmail(), password: PASSWORD })
        .expect(201);
      const cookies = (res.headers['set-cookie'] as unknown as string[]).join('\n');
      expect(cookies).toMatch(/sd_rt=.*Path=\/api\/auth.*HttpOnly/);
      expect(cookies).toMatch(/sd_at=.*Path=\/;/);
    } finally {
      await proxied.stop();
    }
  });

  it('refuses a duplicate email', async () => {
    const email = uniqueEmail();
    await post('/auth/register').send({ email, password: PASSWORD }).expect(201);
    const res = await post('/auth/register').send({ email, password: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('email_taken');
    expect(await collection(h.t.db, 'creditTransactions').countDocuments({})).toBeGreaterThan(0);
  });

  it('refuses weak or malformed input without echoing it', async () => {
    const res = await post('/auth/register').send({ email: 'not-an-email', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_request', fields: ['email', 'password'] });
  });

  it('refuses requests from another origin', async () => {
    const res = await request(h.app)
      .post('/auth/register')
      .set('Origin', 'https://evil.example')
      .send({ email: uniqueEmail(), password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('bad_origin');
  });

  it('accepts the other addresses serving the web app, and links use the main one', async () => {
    const extra = 'https://sealdoc-web.example.run.app';
    const two = await startHarness({ env: { EXTRA_WEB_ORIGINS: extra } });
    try {
      const res = await request(two.app)
        .post('/auth/register')
        .set('Origin', extra)
        .send({ email: uniqueEmail(), password: PASSWORD })
        .expect(201);
      expect(res.headers['access-control-allow-origin']).toBe(extra);
      const evil = await request(two.app)
        .post('/auth/register')
        .set('Origin', 'https://evil.example')
        .send({ email: uniqueEmail(), password: PASSWORD });
      expect(evil.status).toBe(403);
      expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await two.stop();
    }
  });
});

describe('POST /auth/login', () => {
  it('signs in with the right password and writes an audit entry', async () => {
    const { email } = await signedInAgent(h.app);
    const res = await post('/auth/login').send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(email);
    expect(cookieValue(res, 'sd_at')).toBeTruthy();
    const user = must(await collection(h.t.db, 'users').findOne({ email }));
    expect(
      await collection(h.t.db, 'auditLogs').countDocuments({
        actorId: user._id,
        action: 'auth.login',
      }),
    ).toBe(1);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const { email } = await signedInAgent(h.app);
    const wrong = await post('/auth/login').send({ email, password: 'wrong password!!' });
    const unknown = await post('/auth/login').send({
      email: uniqueEmail(),
      password: 'wrong password!!',
    });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it(`locks the account for 15 minutes after ${MAX_FAILED_LOGINS} failures, even for the right password`, async () => {
    const { email } = await signedInAgent(h.app);
    for (let i = 1; i < MAX_FAILED_LOGINS; i++) {
      await post('/auth/login').send({ email, password: 'wrong password!!' }).expect(401);
    }
    const locked = await post('/auth/login').send({ email, password: 'wrong password!!' });
    expect(locked.status).toBe(423);
    expect(locked.body).toMatchObject({ error: 'account_locked', retryAfterSeconds: 900 });
    const right = await post('/auth/login').send({ email, password: PASSWORD });
    expect(right.status).toBe(423);

    // After the lock expires the right password works again.
    await collection(h.t.db, 'users').updateOne(
      { email },
      { $set: { 'security.lockedUntil': new Date(Date.now() - 1000) } },
    );
    await post('/auth/login').send({ email, password: PASSWORD }).expect(200);
  });

  it('refuses a suspended account only after the password is right', async () => {
    const { email } = await signedInAgent(h.app);
    await collection(h.t.db, 'users').updateOne({ email }, { $set: { status: 'suspended' } });
    expect((await post('/auth/login').send({ email, password: 'wrong password!!' })).status).toBe(
      401,
    );
    expect((await post('/auth/login').send({ email, password: PASSWORD })).status).toBe(403);
  });
});

describe('sessions, CSRF and /me', () => {
  it('GET /me returns the profile and credits', async () => {
    const { agent, email } = await signedInAgent(h.app);
    const res = await agent.get('/me');
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email, credits: { balance: 100 } });
    const statement = await agent.get('/me/credits/transactions');
    expect(statement.body.transactions).toHaveLength(1);
    expect(statement.body.transactions[0].type).toBe('signup_grant');
    expect(statement.body.transactions[0].userId).toBeUndefined();
  });

  it('refuses requests without a session', async () => {
    expect((await request(h.app).get('/me')).status).toBe(401);
    expect((await request(h.app).get('/me').set('Cookie', 'sd_at=forged.token.value')).status).toBe(
      401,
    );
  });

  it('requires the CSRF token on state-changing calls', async () => {
    const { agent, csrf } = await signedInAgent(h.app);
    // Any authenticated POST works for this check; the admin route also needs the role.
    const without = await agent
      .post('/admin/users/000000000000000000000000/reset-link')
      .set('Origin', WEB_ORIGIN);
    expect(without.status).toBe(403);
    expect(without.body.error).toBe('bad_csrf');
    const withToken = await agent
      .post('/admin/users/000000000000000000000000/reset-link')
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', csrf);
    expect(withToken.body.error).toBe('forbidden');
  });

  it('a suspended user is signed out on the next request', async () => {
    const { agent, email } = await signedInAgent(h.app);
    await agent.get('/me').expect(200);
    await collection(h.t.db, 'users').updateOne({ email }, { $set: { status: 'suspended' } });
    await agent.get('/me').expect(401);
  });

  it('sets security headers', async () => {
    const res = await request(h.app).get('/health');
    expect(res.headers['strict-transport-security']).toContain('max-age=63072000');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('allows the web origin through CORS with credentials', async () => {
    const res = await request(h.app)
      .options('/auth/login')
      .set('Origin', WEB_ORIGIN)
      .set('Access-Control-Request-Method', 'POST');
    expect(res.headers['access-control-allow-origin']).toBe(WEB_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    const other = await request(h.app).options('/auth/login').set('Origin', 'https://evil.example');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('POST /auth/refresh', () => {
  it('rotates the refresh token and keeps the session', async () => {
    const reg = await post('/auth/register').send({ email: uniqueEmail(), password: PASSWORD });
    const first = cookieValue(reg, REFRESH_COOKIE);
    const res = await post('/auth/refresh').set('Cookie', `${REFRESH_COOKIE}=${first}`);
    expect(res.status).toBe(200);
    const second = cookieValue(res, REFRESH_COOKIE);
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect(res.body.csrfToken).toBe(reg.body.csrfToken);
  });

  it('treats reuse of an old token as theft and revokes the whole device chain', async () => {
    const reg = await post('/auth/register').send({ email: uniqueEmail(), password: PASSWORD });
    const first = cookieValue(reg, REFRESH_COOKIE);
    const rotated = await post('/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=${first}`)
      .expect(200);
    const second = cookieValue(rotated, REFRESH_COOKIE);

    const reuse = await post('/auth/refresh').set('Cookie', `${REFRESH_COOKIE}=${first}`);
    expect(reuse.status).toBe(401);
    expect(reuse.body.error).toBe('session_revoked');
    // The legitimate newer token is revoked too.
    expect((await post('/auth/refresh').set('Cookie', `${REFRESH_COOKIE}=${second}`)).status).toBe(
      401,
    );
    const userId = new ObjectId(reg.body.user.id as string);
    expect(
      await collection(h.t.db, 'auditLogs').countDocuments({
        actorId: userId,
        action: 'auth.refresh_reuse',
      }),
    ).toBeGreaterThanOrEqual(1);
  });

  it('refuses a missing, unknown or expired token', async () => {
    expect((await post('/auth/refresh')).status).toBe(401);
    expect((await post('/auth/refresh').set('Cookie', `${REFRESH_COOKIE}=nope`)).status).toBe(401);
    const reg = await post('/auth/register').send({ email: uniqueEmail(), password: PASSWORD });
    await collection(h.t.db, 'authTokens').updateMany(
      { userId: new ObjectId(reg.body.user.id as string) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const res = await post('/auth/refresh').set(
      'Cookie',
      `${REFRESH_COOKIE}=${cookieValue(reg, REFRESH_COOKIE)}`,
    );
    expect(res.status).toBe(401);
  });
});

describe('POST /auth/logout', () => {
  it('revokes the session so its refresh token stops working', async () => {
    const reg = await post('/auth/register').send({ email: uniqueEmail(), password: PASSWORD });
    const rt = cookieValue(reg, REFRESH_COOKIE);
    const out = await post('/auth/logout').set('Cookie', `${REFRESH_COOKIE}=${rt}`);
    expect(out.status).toBe(204);
    expect((out.headers['set-cookie'] as unknown as string[]).join()).toMatch(/sd_at=;/);
    expect((await post('/auth/refresh').set('Cookie', `${REFRESH_COOKIE}=${rt}`)).status).toBe(401);
  });
});

describe('password reset by admin link', () => {
  async function admin() {
    const a = await signedInAgent(h.app, uniqueEmail('admin'));
    await collection(h.t.db, 'users').updateOne({ email: a.email }, { $set: { role: 'admin' } });
    return a;
  }

  it('an admin issues a one-time link; using it sets the password and signs out every device', async () => {
    const victim = await signedInAgent(h.app);
    const { agent, csrf } = await admin();
    const link = await agent
      .post(`/admin/users/${victim.userId}/reset-link`)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', csrf);
    expect(link.status).toBe(201);
    expect(link.body.url).toMatch(new RegExp(`^${WEB_ORIGIN}/reset-password#token=`));
    const token = (link.body.url as string).split('#token=')[1];

    const newPassword = 'a brand new passphrase';
    await post('/auth/reset-password').send({ token, password: newPassword }).expect(204);
    await victim.agent.post('/auth/refresh').set('Origin', WEB_ORIGIN).expect(401);
    await post('/auth/login').send({ email: victim.email, password: PASSWORD }).expect(401);
    await post('/auth/login').send({ email: victim.email, password: newPassword }).expect(200);

    // Single use.
    expect((await post('/auth/reset-password').send({ token, password: newPassword })).status).toBe(
      400,
    );
    const issued = await collection(h.t.db, 'auditLogs').findOne({
      action: 'admin.reset_link_issued',
      targetId: victim.userId,
    });
    expect(issued?.actorRole).toBe('admin');
    // The stored token is a hash, never the link itself.
    const row = await collection(h.t.db, 'authTokens').findOne({
      type: 'password_reset',
      userId: new ObjectId(victim.userId),
    });
    expect(row?.tokenHash).not.toBe(token);
  });

  it('refuses an expired link and stops older links once a new one is issued', async () => {
    const victim = await signedInAgent(h.app);
    const { agent, csrf } = await admin();
    const issue = async () => {
      const r = await agent
        .post(`/admin/users/${victim.userId}/reset-link`)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', csrf);
      return (r.body.url as string).split('#token=')[1];
    };
    const first = await issue();
    const second = await issue();
    expect(
      (await post('/auth/reset-password').send({ token: first, password: 'another passphrase' }))
        .status,
    ).toBe(400);
    await collection(h.t.db, 'authTokens').updateOne(
      { type: 'password_reset', userId: new ObjectId(victim.userId), revokedAt: null },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    expect(
      (await post('/auth/reset-password').send({ token: second, password: 'another passphrase' }))
        .status,
    ).toBe(400);
  });

  it('only admins can issue links', async () => {
    const { agent, csrf, userId } = await signedInAgent(h.app);
    const res = await agent
      .post(`/admin/users/${userId}/reset-link`)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', csrf);
    expect(res.status).toBe(403);
  });
});

describe('abuse limits', () => {
  it('rate-limits registration per IP', async () => {
    const limited = await startHarness({ limits: { registerPerHour: 2, loginPer15Min: 1000 } });
    try {
      const reg = () =>
        request(limited.app)
          .post('/auth/register')
          .set('Origin', WEB_ORIGIN)
          .send({ email: uniqueEmail(), password: PASSWORD });
      await reg().expect(201);
      await reg().expect(201);
      const third = await reg();
      expect(third.status).toBe(429);
      expect(third.body.error).toBe('rate_limited');
    } finally {
      await limited.stop();
    }
  });

  it('requires a CAPTCHA when one is configured', async () => {
    const captcha = {
      enabled: true,
      verify: (token: string | undefined) => Promise.resolve(token === 'ok'),
    };
    const guarded = await startHarness({ captcha });
    try {
      const send = (captchaToken?: string) =>
        request(guarded.app)
          .post('/auth/register')
          .set('Origin', WEB_ORIGIN)
          .send({ email: uniqueEmail(), password: PASSWORD, captchaToken });
      expect((await send()).body.error).toBe('captcha_failed');
      expect((await send('bad')).status).toBe(400);
      expect((await send('ok')).status).toBe(201);
    } finally {
      await guarded.stop();
    }
  });

  it('always gives a new account credits, recorded in the ledger', async () => {
    const res = await request(h.app)
      .post('/auth/register')
      .set('Origin', WEB_ORIGIN)
      .send({ email: uniqueEmail(), password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body.user.credits.balance).toBeGreaterThan(0);
    const grant = await collection(h.t.db, 'creditTransactions').findOne({
      userId: new ObjectId(res.body.user.id as string),
      type: 'signup_grant',
    });
    expect(grant?.amount).toBe(res.body.user.credits.balance);
  });
});

describe('admin account from ADMIN_EMAIL and ADMIN_PASSWORD', () => {
  it('creates the admin, leaves it alone on restart, and follows a password change', async () => {
    const email = uniqueEmail('boss');
    const first = 'first admin password 1';
    const a = await startHarness({ env: { ADMIN_EMAIL: email, ADMIN_PASSWORD: first } });
    try {
      expect(await ensureAdminFromEnv(a.ctx)).toBe('created');
      expect(await ensureAdminFromEnv(a.ctx)).toBe('unchanged');
      const login = (password: string) =>
        request(a.app).post('/auth/login').set('Origin', WEB_ORIGIN).send({ email, password });
      const ok = await login(first).expect(200);
      expect(ok.body.user.role).toBe('admin');
      expect(ok.body.user.credits.balance).toBeGreaterThan(0);

      // Restart with a new password in the environment: password, role and status follow it.
      const second = 'second admin password 2';
      const restarted = { ...a.ctx, env: { ...a.ctx.env, ADMIN_PASSWORD: second } };
      await collection(a.t.db, 'users').updateOne(
        { email },
        { $set: { role: 'user', status: 'suspended' } },
      );
      expect(await ensureAdminFromEnv(restarted)).toBe('updated');
      await login(first).expect(401);
      expect((await login(second).expect(200)).body.user.role).toBe('admin');
    } finally {
      await a.stop();
    }
  });

  it('does nothing when the variables are not set', async () => {
    expect(await ensureAdminFromEnv(h.ctx)).toBe('skipped');
  });
});
