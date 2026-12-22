// Public browser checks. Each profile gets a fresh storage partition.
// Only anonymous document GETs and static files can leave Chromium.
// The registration payload is observed in memory and blocked before transmission.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

const { chromium } = await import(process.env.DIIME_PLAYWRIGHT_MODULE || 'playwright')
const origin = 'https://www.diime.es'
const pairs = Number(process.env.DIIME_PAIRS ?? 1)
assert.ok(Number.isInteger(pairs) && pairs > 0 && pairs <= 1000)
const names = ['Lucía','Bruno','Marina','Nicolás','Julia','Óscar','Elena','Inés','Luis','Valeria','Rubén','Olga','Iván','Pablo','Álex','Lola','Leo','Carmen','Daniel','Álvaro']
const cities = ['Madrid','Barcelona','Málaga','Valencia','Sevilla']
const browser = await chromium.launch()
const assets = new Map()
const evidence = { origin, pairs, login: [], forms: [], documents: 0, forwardedSubmissions: 0 }
const save = () => writeFileSync('production-forms.json', JSON.stringify(evidence, null, 2))
let nextVisit = 0

async function staticFile(request, url) {
  // Reuse only content-addressed, public Next assets. Never share HTML or cookies.
  if (!assets.has(url)) {
    assets.set(url, (async () => {
      const response = await request.get(url, { maxRedirects: 0, failOnStatusCode: true })
      assert.equal(response.status(), 200)
      return { body: await response.body(), contentType: response.headers()['content-type'] }
    })())
  }
  return assets.get(url)
}

async function visit(path, width, delayScripts, check) {
  const context = await browser.newContext({
    locale: 'es-ES', viewport: { width, height: 900 }, serviceWorkers: 'block'
  })
  const submissions = []
  const errors = []
  let resume
  const gate = new Promise(resolve => { resume = resolve })
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    page.on('pageerror', e => errors.push(e.name))
    page.on('response', r => {
      if (r.request().method() !== 'GET') evidence.forwardedSubmissions++
    })
    await context.routeWebSocket('**/*', ws => ws.close())
    await context.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (req.method() !== 'GET') {
        if (req.method() === 'POST' && url.origin === origin && url.pathname === '/auth/registro' && req.headers()['next-action']) {
          try {
            const payload = JSON.parse(req.postData())?.[0]
            if (payload?.email) submissions.push(payload)
          } catch { /* Unrelated request. No writes may leave this context. */ }
        }
        return route.abort()
      }
      if (url.origin !== origin) return route.abort()
      if (req.isNavigationRequest() && req.url() === origin + path) return route.continue()
      if (!url.pathname.startsWith('/_next/static/')) return route.abort()
      if (delayScripts && req.resourceType() === 'script') await gate
      try {
        await route.fulfill(await staticFile(context.request, req.url()))
      } catch {
        assets.delete(req.url())
        await route.abort().catch(() => {})
      }
    })
    const start = Math.max(Date.now(), nextVisit)
    nextVisit = start + 350
    await sleep(start - Date.now())
    const response = await page.goto(origin + path, { waitUntil: 'commit', timeout: 30000 })
    assert.equal(response?.status(), 200, 'document status')
    assert.equal(page.url(), origin + path)
    evidence.documents++
    await check(page, submissions, resume)
    assert.equal(errors.length, 0, 'page error')
    assert.equal(evidence.forwardedSubmissions, 0, 'unexpected network submission')
  } finally {
    resume()
    await context.close()
  }
}

async function dismiss(page) {
  await page.addLocatorHandler(page.locator('[data-cookie-decision="rechazadas"]'), b => b.click())
  await page.addLocatorHandler(page.locator('#diime-bienvenida[open]'), d => d.locator('button[data-cerrar-bienvenida]').click())
}

async function login(width) {
  const next = encodeURIComponent(width === 390 ? '/mis-solicitudes?tab=disputas' : '/mis-ofertas')
  await visit('/auth/login?next=' + next, width, true, async (page, _, resume) => {
    const submit = page.locator('main form button[type=submit]')
    await submit.waitFor({ state: 'visible' })
    assert.ok(await submit.isDisabled())
    const email = page.locator('#email'), password = page.locator('#password')
    await email.fill('control@example.test')
    await password.fill('corta')
    resume()
    await page.locator('main a[href="/auth/registro?next=' + next + '"]').first().waitFor()
    await dismiss(page)
    assert.ok(await submit.isEnabled())
    assert.ok(await email.inputValue() === 'control@example.test' && await password.inputValue() === 'corta')
    await submit.click()
    await page.getByText('La contraseña debe tener al menos 6 caracteres', { exact: true }).waitFor()
    evidence.login.push({ width, preserved: true, invalidPasswordRejected: true })
  })
}

async function signup(n, pro) {
  const i = n + (pro ? 1000 : 0)
  const id = (pro ? 'P' : 'C') + String(n).padStart(4, '0')
  const width = [390, 1366, 412, 1024][i % 4]
  const next = pro ? '/mi-perfil?completar=profesional' : '/mis-solicitudes'
  const path = '/auth/registro?' + (pro ? 'siguiente=profesional' : 'next=' + encodeURIComponent(next))
  const city = cities[Math.floor((n - 1) / 5) % 5]
  const fields = {
    nombre: names[(i - 1) % names.length],
    apellido: 'Ensayo ' + String.fromCharCode(65 + Math.floor((i - 1) / 20) % 26, 65 + Math.floor((i - 1) / 520)),
    email: 'diime-' + id.toLowerCase() + '@example.test',
    documento: 'QA-' + id,
    password: randomUUID()
  }
  let phase = 'document'
  try {
    await visit(path, width, false, async (page, submissions) => {
      phase = 'return link'
      await page.locator('main a[href="/auth/login?next=' + encodeURIComponent(next) + '"]').first().waitFor()
      await dismiss(page)
      phase = 'consent controls'
      const submit = page.locator('main form button[type=submit]')
      const checks = page.locator('main form button[role=checkbox]')
      assert.ok(await submit.isDisabled())
      await checks.nth(0).click()
      assert.ok(await submit.isDisabled())
      await checks.nth(1).click()
      assert.ok(await submit.isEnabled())
      phase = 'fields'
      for (const [field, value] of Object.entries(fields)) await page.locator('#' + field).fill(value)
      await page.locator('#repeat-password').fill(fields.password)
      phase = 'province'
      await page.getByRole('combobox').last().click()
      await page.getByRole('option', { name: city, exact: true }).click()
      phase = 'blocked submit'
      await submit.click()
      for (let t = 0; t < 100 && !submissions.length; t++) await sleep(100)
      assert.equal(submissions.length, 1)
      phase = 'data check'
      const [sent] = submissions
      const expected = { ...fields, next, ubicacion: city, confirmaMayoriaEdad: true, aceptaTerminos: true }
      for (const [key, value] of Object.entries(expected)) assert.ok(sent[key] === value, key)
    })
    evidence.forms.push({ id, width, city, ok: true })
  } catch (e) {
    evidence.forms.push({ id, width, city, ok: false, phase, error: e.name })
    console.log('FAILED', id, phase, e.name)
    if (n <= 2 || phase === 'document') throw e
  }
}

try {
  await login(390)
  await login(1366)
  await signup(1, false)
  await signup(1, true)
  console.log('Pilot passed for login and registration in both roles')
  let index = 2
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (index < 2 * pairs) {
      const j = index++
      await signup(1 + Math.floor(j / 2), j % 2 === 1)
      if (evidence.forms.length % 100 === 0) {
        save()
        console.log('profiles', evidence.forms.length, 'failures', evidence.forms.filter(f => !f.ok).length)
      }
      assert.ok(evidence.forms.filter(f => !f.ok).length < 5, 'stopping after repeated failures')
    }
  }))
  assert.equal(new Set(evidence.forms.map(f => f.id)).size, pairs * 2)
  assert.ok(evidence.forms.every(f => f.ok))
  console.log('Verified', pairs * 2, 'distinct forms,', evidence.documents, 'documents and', evidence.forwardedSubmissions, 'forwarded submissions')
} finally {
  save()
  await browser.close()
}
