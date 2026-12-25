import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const HOURS = 14;
const hash = (s) => createHash('sha256').update(String(s)).digest();
export const sameText = (a, b) => timingSafeEqual(hash(a), hash(b));

/** Signed cookies. Changing the admin password or a PIN ends the sessions made with it. */
export function createAuth({ secret, adminPassword }) {
  const sign = (text, salt) => createHmac('sha256', `${secret}|${salt}`).update(text).digest('base64url');

  function setCookie(req, res, name, data, salt) {
    const body = Buffer.from(JSON.stringify({ ...data, exp: Date.now() + HOURS * 3600e3 })).toString('base64url');
    res.cookie(name, `${body}.${sign(body, salt)}`, {
      httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: HOURS * 3600e3, path: '/',
    });
  }

  function readCookie(req, name, saltFor) {
    const raw = (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${name}=`));
    if (!raw) return null;
    const [body, mac] = raw.slice(name.length + 1).split('.');
    try {
      const data = JSON.parse(Buffer.from(body, 'base64url').toString());
      const salt = saltFor(data);
      if (salt === null || !mac || !sameText(mac, sign(body, salt)) || data.exp < Date.now()) return null;
      return data;
    } catch {
      return null;
    }
  }

  return {
    checkAdmin: (pw) => typeof pw === 'string' && sameText(pw, adminPassword),
    loginAdmin: (req, res) => setCookie(req, res, 'f2b_admin', { role: 'admin' }, `admin|${adminPassword}`),
    isAdmin: (req) => !!readCookie(req, 'f2b_admin', () => `admin|${adminPassword}`),
    loginJudge: (req, res, c) => setCookie(req, res, 'f2b_judge', { cid: c.id }, `judge|${c.pin}`),
    judgeCompetition(req, getCompetition) {
      let found = null;
      const ok = readCookie(req, 'f2b_judge', (d) => {
        found = getCompetition(d.cid);
        return found ? `judge|${found.pin}` : null;
      });
      return ok ? found : null;
    },
  };
}

/** Blocks an address after too many wrong passwords. Correct logins never count. */
export function createLimiter({ max = 10, windowMs = 15 * 60e3 } = {}) {
  const fails = new Map();
  const current = (ip) => (fails.get(ip) ?? []).filter((t) => t > Date.now() - windowMs);
  return {
    blocked: (ip) => current(ip).length >= max,
    fail(ip) {
      if (fails.size > 10000) fails.clear();
      fails.set(ip, [...current(ip), Date.now()]);
    },
  };
}
