import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../app/actions/ofertas.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

function fixture(estado = 'pendiente', actor = 'provider', writeError = null) {
  const bid = { id: 'bid', profesional_id: 'provider', solicitud_id: 'request', estado }
  const notices = []
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: actor } } }) },
    from(table) {
      const filters = {}
      let patch
      return {
        select() { return this },
        eq(field, value) { filters[field] = value; return this },
        update(values) { patch = values; return this },
        async maybeSingle() {
          if (table === 'solicitudes') return { data: { cliente_id: 'client', estado: 'abierta', titulo: 'Reforma' } }
          assert.equal(table, 'ofertas')
          if (!patch) return { data: { ...bid } }
          assert.deepEqual(filters, { id: 'bid', profesional_id: actor, estado })
          if (writeError) return { error: writeError }
          if (bid.estado !== filters.estado) return { data: null }
          Object.assign(bid, patch)
          return { data: { id: bid.id } }
        },
      }
    },
  }
  const deps = {
    '@/lib/supabase/server': { createClient: async () => db },
    '@/lib/i18n-servidor': { textoServidor: async text => text },
    '@/lib/notificaciones-contexto': { construirLinkNotificacion: () => '/mis-solicitudes' },
    '@/lib/notificaciones': { crearNotificacion: async n => notices.push(n) },
    '@/lib/empresas/identidad': {}, '@/lib/moderacion': {}, '@/lib/hitos': {}, '@/lib/comisiones': {},
    'next/cache': { revalidatePath() {} },
  }
  const api = {}
  new Function('require', 'exports', outputText)(name => {
    assert.ok(Object.hasOwn(deps, name), name)
    return deps[name]
  }, api)
  return { bid, notices, withdraw: () => api.eliminarOferta(bid.id) }
}

test('simultaneous withdrawals close a live offer once and notify only its client', async () => {
  const f = fixture()
  const results = await Promise.all([f.withdraw(), f.withdraw()])
  assert.equal(f.bid.estado, 'retirada')
  assert.equal(results.filter(x => x.success).length, 1)
  assert.equal(results.filter(x => x.error).length, 1)
  assert.deepEqual(f.notices.map(n => [n.usuarioId, n.tipo]), [['client', 'oferta_retirada']])
})

test('foreign or closed offers stay unchanged', async () => {
  for (const [estado, actor] of [['pendiente', 'outsider'], ['aceptada'], ['rechazada'], ['retirada']]) {
    const f = fixture(estado, actor)
    assert.ok((await f.withdraw()).error)
    assert.equal(f.bid.estado, estado)
    assert.equal(f.notices.length, 0)
  }
})

test('failed withdrawals never leak SQL details or send a notice', async () => {
  const f = fixture('pendiente', 'provider', { message: 'foreign key constraint on ofertas_planes_hitos' })
  const result = await f.withdraw()
  assert.match(result.error, /No se pudo retirar la oferta/)
  assert.doesNotMatch(result.error, /ofertas_planes_hitos/)
  assert.equal(f.notices.length, 0)
})
