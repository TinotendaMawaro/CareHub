#!/usr/bin/env node
/**
 * Moves CareHub's database and files from the current Supabase project to a new one in Sydney
 * (ap-southeast-2), so participant data is held in Australia.
 *
 * Reads from .env.local (never printed):
 *   DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY              the current project
 *   NEW_DATABASE_URL, NEW_SUPABASE_URL, NEW_SUPABASE_SERVICE_ROLE_KEY              the new Sydney project
 *
 *   node scripts/move-to-sydney.mjs check   read-only: both projects reachable, new one empty and in Sydney
 *   node scripts/move-to-sydney.mjs run     build the schema on the new project, copy data and files, verify
 *
 * The old project is only ever read. Run it with the app paused (no one working) so nothing
 * changes mid-copy; it takes a minute or two at today's size.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import dotenv from "dotenv";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: join(root, ".env.local") });
const MIGRATIONS = join(root, "supabase", "migrations");
const mode = process.argv[2];
const anyRegion = process.argv.includes("--any-region");

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const need = ["DATABASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEW_DATABASE_URL", "NEW_SUPABASE_URL", "NEW_SUPABASE_SERVICE_ROLE_KEY"];
const missing = need.filter((k) => !process.env[k]);
if (isMain) {
  if (!["check", "run"].includes(mode)) { console.log("Usage: node scripts/move-to-sydney.mjs check|run"); process.exit(1); }
  if (missing.length) { console.error(`Add to .env.local: ${missing.join(", ")}`); process.exit(1); }
  if (process.env.NEW_DATABASE_URL === process.env.DATABASE_URL) { console.error("NEW_DATABASE_URL is the same as DATABASE_URL."); process.exit(1); }
}

const connect = async (url) => { const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } }); await c.connect(); return c; };
const regionOf = (url) => /(ap|us|eu|ca|sa|me|af)-[a-z]+-\d/.exec(url)?.[0] ?? "unknown";
const log = (...a) => console.log(...a);

// Supabase-managed auth tables worth keeping: people, their sign-in methods and 2FA. Sessions are not copied (everyone signs in again).
const AUTH_TABLES = ["users", "identities", "mfa_factors"];

async function columns(c, schema, table) {
  const r = await c.query(
    `select a.attname, a.attidentity from pg_attribute a join pg_class k on k.oid = a.attrelid join pg_namespace n on n.oid = k.relnamespace
      where n.nspname = $1 and k.relname = $2 and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' order by a.attnum`, [schema, table]);
  return r.rows;
}

export async function tables(c, schema) {
  const r = await c.query(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind in ('r','p') order by 1`, [schema]);
  return r.rows.map((x) => x.relname);
}

const q = (id) => `"${id.replace(/"/g, '""')}"`;

export async function copyTable(from, to, schema, table) {
  const [src, dst] = [await columns(from, schema, table), await columns(to, schema, table)];
  const dstNames = new Set(dst.map((x) => x.attname));
  const cols = src.map((x) => x.attname).filter((n) => dstNames.has(n));
  if (!cols.length) return 0;
  const identity = dst.some((x) => x.attidentity === "a" && cols.includes(x.attname));
  const list = cols.map(q).join(", ");
  const name = `${q(schema)}.${q(table)}`;
  let copied = 0;
  for (let offset = 0; ; offset += 1000) {
    const r = await from.query(`select coalesce(json_agg(t), '[]')::text j from (select ${list} from ${name} order by ctid offset ${offset} limit 1000) t`);
    const rows = JSON.parse(r.rows[0].j);
    if (!rows.length) break;
    await to.query(
      `insert into ${name} (${list}) ${identity ? "overriding system value" : ""} select ${list} from json_populate_recordset(null::${name}, $1::json) on conflict do nothing`,
      [r.rows[0].j]);
    copied += rows.length;
    if (rows.length < 1000) break;
  }
  return copied;
}

export async function count(c, schema, table) {
  return Number((await c.query(`select count(*)::int n from ${q(schema)}.${q(table)}`)).rows[0].n);
}

async function storageFetch(base, key, path, init = {}) {
  const res = await fetch(`${base.replace(/\/$/, "")}/storage/v1/${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, apikey: key, ...(init.headers ?? {}) } });
  if (!res.ok) throw new Error(`storage ${path}: ${res.status} ${await res.text().catch(() => "")}`.slice(0, 300));
  return res;
}

async function check() {
  const oldDb = await connect(process.env.DATABASE_URL);
  const newDb = await connect(process.env.NEW_DATABASE_URL);
  const region = regionOf(process.env.NEW_DATABASE_URL);
  log(`current project region: ${regionOf(process.env.DATABASE_URL)}`);
  log(`new project region:     ${region}`);
  const fresh = (await newDb.query(`select to_regclass('public.organisation') is null fresh`)).rows[0].fresh;
  log(`new project is empty:   ${fresh ? "yes" : "NO (it already has CareHub tables)"}`);
  const v = async (c) => (await c.query("show server_version")).rows[0].server_version;
  log(`postgres versions:      ${await v(oldDb)} -> ${await v(newDb)}`);
  const ext = (await newDb.query(`select name from pg_available_extensions where name in ('pg_cron','pgcrypto','uuid-ossp')`)).rows.map((r) => r.name);
  log(`extensions available:   ${ext.sort().join(", ")}`);
  const auth = (await oldDb.query(`select (select count(*) from auth.users)::int users, (select count(*) from storage.objects)::int files`)).rows[0];
  log(`to copy:                ${auth.users} users, ${(await tables(oldDb, "public")).length} tables, ${auth.files} files`);
  await storageFetch(process.env.NEW_SUPABASE_URL, process.env.NEW_SUPABASE_SERVICE_ROLE_KEY, "bucket");
  log("new storage API:        reachable");
  await oldDb.end(); await newDb.end();
  const ok = fresh && (region === "ap-southeast-2" || anyRegion);
  if (!ok) { console.error(region !== "ap-southeast-2" ? "\nThe new project isn't in Sydney (ap-southeast-2)." : "\nThe new project isn't empty."); process.exit(1); }
  log("\nReady. Pause the app, then: node scripts/move-to-sydney.mjs run");
}

async function run() {
  const oldDb = await connect(process.env.DATABASE_URL);
  const newDb = await connect(process.env.NEW_DATABASE_URL);
  if (regionOf(process.env.NEW_DATABASE_URL) !== "ap-southeast-2" && !anyRegion) throw new Error("The new project isn't in Sydney (ap-southeast-2).");
  if (!(await newDb.query(`select to_regclass('public.organisation') is null fresh`)).rows[0].fresh) throw new Error("The new project already has CareHub tables. Use a fresh project.");

  // 1. Schema: every migration, in order, as on the current project
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  await newDb.query(`create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text)`);
  for (const f of files) {
    const sql = readFileSync(join(MIGRATIONS, f), "utf8");
    await newDb.query("begin");
    try { await newDb.query(sql); await newDb.query("commit"); }
    catch (e) { await newDb.query("rollback"); throw new Error(`[${f}] ${e.message}`); }
    const [v, ...rest] = f.replace(".sql", "").split("_");
    await newDb.query(`insert into supabase_migrations.schema_migrations (version, name, statements) values ($1, $2, $3) on conflict do nothing`, [v, rest.join("_"), [sql]]);
  }
  log(`schema: ${files.length} migrations applied`);

  // 2. Data, with triggers and foreign keys held off so rows go in exactly as they are
  await newDb.query("begin");
  try {
    await newDb.query("set local session_replication_role = replica");
    const pub = await tables(oldDb, "public");
    const newPub = new Set(await tables(newDb, "public"));
    const shared = pub.filter((t) => newPub.has(t));
    // the migrations seed some rows (organisation, catalogue): replace them with the real ones
    if (shared.length) await newDb.query(`truncate ${shared.map((t) => `public.${q(t)}`).join(", ")} cascade`);
    for (const t of AUTH_TABLES) log(`auth.${t}: ${await copyTable(oldDb, newDb, "auth", t)}`);
    let rows = 0;
    for (const t of shared) rows += await copyTable(oldDb, newDb, "public", t);
    log(`public: ${shared.length} tables, ${rows} rows`);
    const missing = pub.filter((t) => !newPub.has(t));
    if (missing.length) log(`not on the new project (left behind): ${missing.join(", ")}`);
    // sequences (invoice numbers and the like) carry on from where they were
    const seqs = (await oldDb.query(`select schemaname, sequencename, last_value from pg_sequences where schemaname = 'public' and last_value is not null`)).rows;
    for (const s of seqs) await newDb.query(`select setval($1, $2, true)`, [`${q(s.schemaname)}.${q(s.sequencename)}`, s.last_value]);
    log(`sequences: ${seqs.length}`);
    await newDb.query("commit");
  } catch (e) { await newDb.query("rollback"); throw e; }

  // 3. Files: bucket settings, then every object through the storage API
  const buckets = (await oldDb.query(`select id, name, public, file_size_limit, allowed_mime_types from storage.buckets`)).rows;
  for (const b of buckets) {
    await newDb.query(`insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ($1,$2,$3,$4,$5)
      on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types`,
      [b.id, b.name, b.public, b.file_size_limit, b.allowed_mime_types]);
  }
  const objects = (await oldDb.query(`select bucket_id, name, metadata->>'mimetype' mime from storage.objects order by bucket_id, name`)).rows;
  for (const o of objects) {
    const path = `${encodeURIComponent(o.bucket_id)}/${o.name.split("/").map(encodeURIComponent).join("/")}`;
    const body = await (await storageFetch(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, `object/${path}`)).arrayBuffer();
    await storageFetch(process.env.NEW_SUPABASE_URL, process.env.NEW_SUPABASE_SERVICE_ROLE_KEY, `object/${path}`, {
      method: "POST", body, headers: { "Content-Type": o.mime || "application/octet-stream", "x-upsert": "true" },
    });
  }
  log(`files: ${buckets.length} buckets, ${objects.length} objects`);

  // Public file links (e.g. the logo) contain the project address: point them at the new one.
  const oldBase = process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, ""), newBase = process.env.NEW_SUPABASE_URL.replace(/\/$/, "");
  const urlCols = (await newDb.query(`select table_name, column_name from information_schema.columns
      where table_schema = 'public' and data_type = 'text' and (column_name like '%url%' or column_name like '%avatar%' or column_name like '%picture%')
        and table_name in (select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE')`)).rows;
  let relinked = 0;
  for (const c of urlCols) {
    const r = await newDb.query(`update public.${q(c.table_name)} set ${q(c.column_name)} = replace(${q(c.column_name)}, $1, $2) where ${q(c.column_name)} like $3`, [oldBase, newBase, `${oldBase}%`]);
    relinked += r.rowCount ?? 0;
  }
  log(`file links updated: ${relinked}`);

  // 4. Verify: same row counts everywhere
  const bad = [];
  for (const t of AUTH_TABLES) if ((await count(oldDb, "auth", t)) !== (await count(newDb, "auth", t))) bad.push(`auth.${t}`);
  for (const t of await tables(oldDb, "public")) {
    const exists = (await newDb.query(`select to_regclass($1) is not null e`, [`public.${q(t)}`])).rows[0].e;
    if (exists && (await count(oldDb, "public", t)) !== (await count(newDb, "public", t))) bad.push(`public.${t}`);
  }
  await oldDb.end(); await newDb.end();
  if (bad.length) throw new Error(`Row counts differ for: ${bad.join(", ")}`);
  log("\nVerified: every table has the same number of rows. Now switch the app to the new project.");
}

if (isMain) (mode === "check" ? check() : run()).catch((e) => { console.error(`\nStopped: ${e.message}`); process.exit(1); });
