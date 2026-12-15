// Vérifications web de Cursus sur la démo (données fictives), pour chaque profil et sans compte :
// liens cassés (toutes les pages atteignables), affichage à 360 px sans défilement horizontal et
// accessibilité (axe-core, défauts sérieux ou critiques). Échoue au premier défaut relevé, avec la
// liste complète dans le journal. Lancé par le workflow « Qualité web ».
import { chromium } from 'playwright';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const base = process.env.CURSUS_URL ?? 'https://localhost:8443';
const password = 'demo-cursus';
const maxPages = Number(process.env.MAX_PAGES ?? 60);
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
// Liens qui changent l'état de la session ou téléchargent : leur adresse est vérifiée, pas visitée
const notVisited = /deconnexion|logout|\.pdf$|export|\/bilan/i;

const browser = await chromium.launch();
const problems = [];

function totp(secret, offset = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secret.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const hash = createHmac('sha1', key).update(counter).digest();
  const start = hash[19] & 0xf;
  const value = ((hash[start] & 0x7f) << 24) | (hash[start + 1] << 16) | (hash[start + 2] << 8) | hash[start + 3];

  return String(value % 1000000).padStart(6, '0');
}

async function session(email) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 740 },
    ignoreHTTPSErrors: true,
    locale: 'fr-FR',
    // La CSP de l'application refuse les scripts sans nonce : axe est injecté par le test seulement.
    bypassCSP: true,
  });
  const page = await context.newPage();
  if (email === null) {
    return { context, page, who: 'visiteur' };
  }
  await page.goto(`${base}/connexion`);
  await page.fill('#email', email);
  await page.fill('#password', password);
  await Promise.all([page.waitForLoadState('networkidle'), page.click('button[type=submit]')]);
  if (page.url().includes('/double-authentification')) {
    const secret = (await page.textContent('#totp-secret')).trim();
    for (const offset of [0, -1, 1]) {
      await page.fill('#code', totp(secret, offset));
      await Promise.all([page.waitForLoadState('networkidle'), page.click('button[type=submit]')]);
      if (!page.url().includes('/double-authentification')) {
        break;
      }
    }
  }

  return { context, page, who: email };
}

function sameSite(href) {
  try {
    const url = new URL(href, base);
    return url.origin === new URL(base).origin ? url : null;
  } catch {
    return null;
  }
}

async function checkPage(page, who, path) {
  // Pas de défilement horizontal à 360 px
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 1) {
    problems.push(`${who} ${path} : déborde de ${overflow} px à 360 px de large`);
  }
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document, { resultTypes: ['violations'] });
    return result.violations
      .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
      .map((violation) => `${violation.id} (${violation.nodes.length})`);
  });
  for (const violation of violations) {
    problems.push(`${who} ${path} : accessibilité ${violation}`);
  }
}

async function crawl(email, starts) {
  const { context, page, who } = await session(email);
  const seen = new Set();
  const queue = [...starts];
  let visited = 0;
  while (queue.length > 0 && visited < maxPages) {
    const path = queue.shift();
    if (seen.has(path)) {
      continue;
    }
    seen.add(path);
    if (notVisited.test(path)) {
      // Adresse vérifiée sans quitter la session : un téléchargement ou une sortie répond 2xx ou 3xx
      const response = await page.request.get(`${base}${path}`, { maxRedirects: 0 });
      if (response.status() >= 400 && !/deconnexion|logout/i.test(path)) {
        problems.push(`${who} ${path} : réponse ${response.status()}`);
      }
      continue;
    }
    const response = await page.goto(`${base}${path}`);
    await page.waitForLoadState('networkidle');
    visited += 1;
    if (!response || response.status() >= 400) {
      problems.push(`${who} ${path} : réponse ${response?.status() ?? 'aucune'}`);
      continue;
    }
    // Un fichier texte (security.txt, robots.txt) n'est pas une page : ni mise en page ni axe
    if (!(response.headers()['content-type'] ?? '').includes('text/html')) {
      continue;
    }
    await checkPage(page, who, path);
    const hrefs = await page.$$eval('a[href]', (links) => links.map((link) => link.getAttribute('href')));
    for (const href of hrefs) {
      const url = sameSite(href);
      if (url === null) {
        continue;
      }
      // Une ancre dans la même page n'est pas une page de plus
      const next = url.pathname + url.search;
      if (!seen.has(next)) {
        queue.push(next);
      }
    }
  }
  console.log(`${who} : ${visited} page(s) vérifiée(s)`);
  await context.close();
}

await crawl(null, ['/', '/connexion', '/mentions-legales']);
await crawl('lucas.bernard@cursus.test', ['/']);
await crawl('marc.lefebvre@cursus.test', ['/']);
await crawl('claire.fontaine@cursus.test', ['/']);
await browser.close();

if (problems.length > 0) {
  console.error(`${problems.length} défaut(s) :`);
  for (const problem of problems) {
    console.error(`- ${problem}`);
  }
  process.exit(1);
}
console.log('Aucun lien cassé, aucun débordement à 360 px, aucun défaut d\'accessibilité sérieux.');
