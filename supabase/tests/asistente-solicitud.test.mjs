import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
const { PGlite } = await import(process.env.PGLITE_PATH ? pathToFileURL(process.env.PGLITE_PATH).href : "@electric-sql/pglite")

test("la cuota se aplica por cuenta, renueva la ventana y no se puede manipular desde el cliente", async () => {
  const db = new PGlite()
  const usuario = "00000000-0000-4000-8000-000000000001"
  const otro = "00000000-0000-4000-8000-000000000002"
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as $$select current_setting('prueba.usuario', true)::uuid$$;
      create function auth.jwt() returns jsonb language sql as $$select current_setting('prueba.jwt', true)::jsonb$$;
    `)
    await db.exec(await readFile(new URL("../migrations/20261209091000_cuota_asistente_solicitud.sql", import.meta.url), "utf8"))
    await db.query("insert into auth.users values ($1), ($2)", [usuario, otro])
    const sujeto = (id) => db.query("select set_config('prueba.usuario', $1, false)", [id])
    const consumir = async () => (await db.query("select public.consumir_cuota_asistente_solicitud() as permitido")).rows[0].permitido
    await db.exec("set role authenticated")
    await sujeto(usuario)
    await db.query("select set_config('prueba.jwt', $1, false)", [JSON.stringify({ is_anonymous: true })])
    assert.equal(await consumir(), false)
    await db.query("select set_config('prueba.jwt', '{}', false)")
    for (let i = 0; i < 20; i++) assert.equal(await consumir(), true)
    assert.equal(await consumir(), false)
    await sujeto(otro)
    assert.equal(await consumir(), true)
    await assert.rejects(db.exec("delete from public.asistente_solicitud_cuota"), /permission denied/)
    await db.exec("reset role")
    await db.query("update public.asistente_solicitud_cuota set inicio = now() - interval '61 minutes' where usuario_id = $1", [usuario])
    await db.exec("set role authenticated")
    await sujeto(usuario)
    assert.equal(await consumir(), true)
    await db.exec("set role anon")
    await assert.rejects(consumir, /permission denied/)
  } finally { await db.close() }
})
