import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import { act } from "./local.mjs"

// Solo el gateway desechable de esta ejecución puede devolver el 502.
export async function comprobarPerfil(profesional) {
  const { id } = JSON.parse(readFileSync(".build/qa-privada/docker.json", "utf8"))
  assert.match(id, /^[a-f0-9]{32}$/)
  const docker = (...args) =>
    execFileSync("docker", ["--host=unix:///var/run/docker.sock", ...args], {
      timeout: 10000,
      encoding: "utf8",
    }).trim()
  const gateway = docker(
    "ps",
    "--no-trunc",
    "--filter",
    "name=^/diime-qa-gateway$",
    "--filter",
    "label=es.diime.qa.ejecucion=" + id,
    "--format",
    "{{.ID}}",
  )
  assert.match(gateway, /^[a-f0-9]{64}$/)
  const formulario = {
    solicitud_id: randomUUID(),
    precio: 120,
    tiempo_estimado: 3,
    unidad_tiempo: "dias",
    descripcion: "La propuesta incluye materiales, el servicio de instalación y la prueba final.",
    acepta_gastos: true,
    modalidad_pago: "unico",
    plan_hitos: [],
  }
  const intentar = () => act(profesional, "crearOferta", [formulario], "/demandas")
  assert.match((await intentar()).error, /demanda ya no está disponible/)
  const flag = "/tmp/diime-corte-perfil"
  docker("exec", gateway, "touch", flag)
  try {
    const respuesta = await intentar()
    assert.equal(respuesta.codigo, "ERROR_LECTURA_PERFIL")
    assert.match(respuesta.error, /Inténtalo de nuevo/)
  } finally {
    docker("exec", gateway, "rm", "-f", flag)
  }
  assert.match((await intentar()).error, /demanda ya no está disponible/)
}
