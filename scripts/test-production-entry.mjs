// Exercise public links and two server-side validation failures. Never send
// an address with a deliverable domain, an identity number or a valid signup.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
const { chromium } = await import(process.env.DIIME_PLAYWRIGHT_MODULE || 'playwright')
const origin = 'https://www.diime.es'
const browser = await chromium.launch()
const allowed = new Set(['/', '/convertirse-profesional', '/auth/login', '/auth/registro', '/mis-solicitudes'])
try {
  for (const pro of [false, true]) {
    const context = await browser.newContext({
      locale: 'es-ES', serviceWorkers: 'block', viewport: { width: pro ? 1366 : 390, height: 900 }
    })
    let allowInvalid = false
    const next = pro ? '/mi-perfil?completar=profesional' : '/#publicar-demanda'
    const formPath = '/auth/registro?' + (pro ? 'siguiente=profesional' : 'next=' + encodeURIComponent(next))
    const issued = []
    const errors = []
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    page.on('pageerror', e => errors.push(e.name))
    await context.routeWebSocket('**/*', ws => ws.close())
    await context.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) return route.abort()
      if (req.method() === 'GET' && (allowed.has(url.pathname) || url.pathname.startsWith('/_next/static/'))) {
        return route.continue()
      }
      if (req.method() === 'POST' && req.url() === origin + formPath && req.headers()['next-action'] && allowInvalid) {
        let args
        try { args = JSON.parse(req.postData()) } catch { return route.abort() }
        const body = args?.[0]
        if (args?.length === 1 && body?.email === 'prueba@invalid' && body.documento === 'ENSAYO' &&
            body.nombre === (pro ? 'Prueba' : ' ') && body.apellido === 'Validación' && body.next === next) {
          allowInvalid = false
          const res = await route.fetch({ maxRedirects: 0 })
          issued.push(res.status())
          return route.fulfill({ response: res })
        }
      }
      return route.abort()
    })
    try {
      await page.addLocatorHandler(page.locator('[data-cookie-decision="rechazadas"]'), b => b.click())
      await page.addLocatorHandler(page.locator('#diime-bienvenida[open]'), d => d.locator('button[data-cerrar-bienvenida]').click())
      if (pro) {
        await page.goto(origin + '/convertirse-profesional')
      } else {
        await page.goto(origin + '/mis-solicitudes?tab=disputas')
        const suffix = '?next=' + encodeURIComponent('/mis-solicitudes?tab=disputas')
        for (const dest of ['registro', 'login']) await page.locator('main a[href="/auth/' + dest + suffix + '"]').first().waitFor()
        await page.goto(origin + '/')
        await page.locator('#publicar-demanda a[href="' + formPath + '"]').click()
      }
      await page.waitForURL(origin + formPath)
      await page.locator('main a[href="/auth/login?next=' + encodeURIComponent(next) + '"]').first().waitFor()
      const password = randomUUID()
      const consent = page.locator('main form button[role=checkbox]')
      await consent.nth(0).click()
      await consent.nth(1).click()
      const fields = { nombre: pro ? 'Prueba' : ' ', apellido: 'Validación', email: 'prueba@invalid', documento: 'ENSAYO', password, 'repeat-password': password }
      for (const [k, value] of Object.entries(fields)) await page.locator('#' + k).fill(value)
      allowInvalid = true
      await page.locator('main form button[type=submit]').click()
      await page.getByText(pro ? 'Email inválido' : 'Indica tu nombre y apellidos.', { exact: true }).waitFor()
      assert.deepEqual(issued, [200])
      assert.equal(errors.length, 0)
      assert.ok(!(await context.cookies()).some(c => c.name.includes('-auth-token')))
      console.log(pro ? 'Professional' : 'Client', 'public journey and server rejection OK, no session')
    } finally { await context.close() }
  }
} finally { await browser.close() }
