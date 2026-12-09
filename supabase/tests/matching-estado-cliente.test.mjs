import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { textoEstadoMatching } from "../../lib/matching/estado-cliente.ts"

const { PGlite } = await import(process.env.PGLITE_PATH ? pathToFileURL(process.env.PGLITE_PATH).href : "@electric-sql/pglite")
const id = n => "b1000000-0000-4000-8000-" + String(n).padStart(12, "0")

test("el titular solo recibe contadores de sus solicitudes con búsqueda y los externos cuentan tras confirmarse", async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth; create schema diime_private;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create table profiles(id uuid primary key, cuenta_eliminada timestamptz);
      create table solicitudes(id uuid primary key, cliente_id uuid, estado text default 'abierta');
      create table diime_private.matching_procesos(solicitud_id uuid primary key, estado text);
      create table diime_private.matching_destinos(id uuid default gen_random_uuid(), solicitud_id uuid, usuario_id uuid, estado text);
    `)
    await db.exec(await readFile(new URL("../migrations/20261209160100_estado_matching_mis_solicitudes.sql", import.meta.url), "utf8"))
    const titular = id(1), otro = id(2), abierta = id(3), ajena = id(4), historica = id(5), vacia = id(6)
    await db.query("insert into profiles(id) values ($1),($2)", [titular, otro])
    await db.query("insert into solicitudes(id,cliente_id) values ($1,$5),($2,$6),($3,$5),($4,$5)", [abierta, ajena, historica, vacia, titular, otro])
    await db.query("insert into diime_private.matching_procesos values ($1,'pendiente'),($2,'terminado'),($3,'terminado')", [abierta, ajena, vacia])
    await db.query("insert into diime_private.matching_destinos(solicitud_id, usuario_id, estado) values ($1,$2,'omitido'),($1,null,'enviado'),($1,null,'pendiente')", [abierta, id(7)])
    const leer = async () => (await db.query("select * from public.estado_matching_mis_solicitudes($1) order by solicitud_id", [[abierta, ajena, historica, vacia]])).rows
    const identificar = actor => db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor])
    await db.exec("set role authenticated")
    await identificar(titular)
    assert.deepEqual(await leer(), [
      { solicitud_id: abierta, estado: "pendiente", avisados: 2 },
      { solicitud_id: vacia, estado: "terminado", avisados: 0 },
    ])
    await identificar(otro)
    assert.deepEqual(await leer(), [{ solicitud_id: ajena, estado: "terminado", avisados: 0 }])
    await identificar("")
    assert.deepEqual(await leer(), [])
    await db.exec("reset role")
    await db.query("update diime_private.matching_destinos set estado='revision' where usuario_id is null and estado='pendiente'")
    await db.query("update diime_private.matching_procesos set estado='revision' where solicitud_id=$1", [abierta])
    await db.exec("set role authenticated")
    await identificar(titular)
    assert.deepEqual((await leer())[0], { solicitud_id: abierta, estado: "revision", avisados: 2 })
    await db.exec("reset role; set role anon")
    await assert.rejects(leer, /permission denied/)
  } finally { await db.close() }
})

test("la tarjeta distingue la búsqueda, los avisos confirmados, la revisión y los históricos", () => {
  const t = (texto, datos) => texto.replace("{count}", String(datos?.count))
  const mostrar = (estado, avisados) => textoEstadoMatching({ estado, avisados }, t)
  assert.equal(textoEstadoMatching(null, t), "")
  assert.match(mostrar("pendiente", 0), /^Buscando/)
  assert.match(mostrar("pendiente", 1), /^1 proveedor avisado.*Buscando/)
  assert.equal(mostrar("pendiente", 3), "3 proveedores avisados.")
  assert.match(mostrar("revision", 0), /^Estamos comprobando/)
  assert.match(mostrar("revision", 2), /^2 proveedores avisados.*comprobando/)
  assert.equal(mostrar("terminado", 3), "3 proveedores avisados.")
  assert.equal(mostrar("con_ofertas", 0), "Ya has recibido ofertas para esta solicitud.")
  assert.match(mostrar("terminado", 0), /^No hemos encontrado/)
})
