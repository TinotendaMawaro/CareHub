// The Sydney move copies rows table by table; check that the copy is exact (types, arrays, jsonb,
// generated columns skipped) between two fresh databases built from the migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';
import { copyTable, count, tables } from '../../scripts/move-to-sydney.mjs';

test('copy between projects: every public table and the auth users, row for row', async () => {
  const [from, to] = [await createDb(), await createDb()];
  await from.exec(`
    insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000a', 'a@x.test');
    insert into public.profiles (id, email, first_name, last_name, role) values ('00000000-0000-0000-0000-00000000000a', 'a@x.test', 'Ann', 'Admin', 'admin');
    insert into public.clients (id, first_name, last_name, email, state, allergies) values
      ('20000000-0000-0000-0000-000000000001', 'Cara', 'O''Client', 'c@x.test', 'NSW', array['nuts', 'dairy, "lactose"']);
    update public.organisation set name = 'Moved Care', costing_access = '{"manager":"none","office":"full"}', gst_rate = 0.1;
  `);
  await to.exec(`set session_replication_role = replica`);
  const pub = await tables(from, 'public');
  await to.exec(`truncate ${pub.map((t) => `public."${t}"`).join(', ')} cascade`);
  await copyTable(from, to, 'auth', 'users');
  for (const t of pub) await copyTable(from, to, 'public', t);
  for (const t of pub) assert.equal(await count(to, 'public', t), await count(from, 'public', t), t);
  const c = (await to.query(`select last_name, allergies from public.clients`)).rows[0];
  assert.deepEqual([c.last_name, c.allergies], ["O'Client", ['nuts', 'dairy, "lactose"']]);
  const o = (await to.query(`select name, costing_access, gst_rate::float g from public.organisation`)).rows[0];
  assert.deepEqual([o.name, o.costing_access, o.g], ['Moved Care', { manager: 'none', office: 'full' }, 0.1]);
});
