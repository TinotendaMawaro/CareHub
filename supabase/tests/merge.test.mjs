// Where the rostering upgrades meet funding, matching and the family portal. Run: npm run test:db
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as } from './harness.mjs';

const OFFICE = '00000000-0000-0000-0000-0000000000a2', FAM = '00000000-0000-0000-0000-0000000000f1', K = '30000000-0000-0000-0000-0000000000f1';
const U = [1, 2].map((n) => `00000000-0000-0000-0000-0000000000b${n}`), CG = [1, 2].map((n) => `10000000-0000-0000-0000-0000000000b${n}`);
const client = (n) => `20000000-0000-0000-0000-00000000000${n}`;
let db, today;
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const arg = (a) => (a !== null && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a);
const rows = (user, fn, ...args) => as(db, user, async () => (await db.query(`select * from public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args.map(arg))).rows);
const rpc = async (...a) => Object.values((await rows(...a))[0] ?? {})[0];
const rejects = (p, re) => assert.rejects(p, (e) => (re.test(e.message) ? true : (console.error('got:', e.message), false)));
const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const monday = () => { let n = 14; while (new Date(`${day(n)}T00:00:00Z`).getUTCDay() !== 1) n++; return n; };
const book = async (date, o = {}) => (await rpc(OFFICE, 'create_shifts', { client_ids: [client(1)], worker_ids: [], date, support_family: 'community', ratio: '1:1', blocks: [{ start_time: '09:00', end_time: '12:00' }], ...o })).shift_ids[0];
const lines = (s) => q(`select item_number i, units::float u from public.shift_segments where shift_id = $1 order by seg_start`, [s]);

before(async () => {
  db = await createDb();
  await db.exec(`
    insert into auth.users (id, email) values ('${OFFICE}','o@x.test'),('${FAM}','sam@x.test'),${U.map((u, i) => `('${u}','w${i}@x.test')`)};
    insert into public.profiles (id,email,first_name,role) values ('${OFFICE}','o@x.test','Olly','office'),${U.map((u, i) => `('${u}','w${i}@x.test','W${i}','caregiver')`)};
    insert into public.caregivers (id,user_id,name,email) values ${CG.map((c, i) => `('${c}','${U[i]}','Worker ${i + 1}','w${i}@x.test')`)};
    insert into public.clients (id,first_name,last_name,email,state) select ('20000000-0000-0000-0000-00000000000' || n)::uuid, 'Client', n::text, n || '@x.test', 'NSW' from generate_series(1, 2) n;
    insert into public.support_families (family_key,label) values ('community','Community access');
    insert into public.support_items (item_number,name,family_key,time_band,ratio,unit,is_sleepover,support_category,price_national) values
      ('WD','Weekday day','community','weekday_day','1:1','Hour',false,1,60),('ALT','Other','community','any','1:1','Hour',false,1,50),('EACH','Visit','community','any','1:1','Each',false,1,90);
    update public.support_items set active = false where item_number in ('ALT','EACH');
    insert into public.family_contacts (id,user_id,email,full_name) values ('${K}','${FAM}','sam@x.test','Sam Family');
    insert into public.family_links (contact_id, client_id) values ('${K}','${client(1)}');
  `);
  today = (await one(`select public.today_local()::text as d`)).d;
});

describe('pricing', () => {
  test('care cover bills nobody, needs no fund and adds no hours', async () => {
    const d = day(monday());
    const s = await book(d);
    assert.deepEqual(await lines(s), [{ i: 'WD', u: 3 }]);
    await rpc(OFFICE, 'set_billing_mode', [s], 'cover');
    assert.deepEqual(await lines(s), []);
    const c = await one(`select total::float t, hours::float h, billed_percent p from public.shift_client_cost where shift_id = $1`, [s]);
    assert.deepEqual([c.t, c.h, Number(c.p)], [0, 0, 0]);
    assert.equal((await rows(OFFICE, 'unfunded_shifts', d, d, null)).filter((x) => x.shift_id === s).length, 0);
    await rpc(OFFICE, 'set_billing_mode', [s], 'standard');
    assert.deepEqual(await lines(s), [{ i: 'WD', u: 3 }]);
  });

  test('a cost code is counted in its own unit; parts and attendance work together', async () => {
    const d = day(monday() + 1);
    const s = await book(d);
    await rpc(OFFICE, 'set_shift_billing', s, client(1), { item_number: 'EACH' });
    assert.deepEqual(await lines(s), [{ i: 'EACH', u: 1 }]);
    await db.query(`insert into public.shift_splits (shift_id, client_id, start_time, end_time, item_number, sort)
      select id, client_id, start_time, start_time + interval '2 hours', 'ALT', 0 from public.shifts where id = $1
      union all select id, client_id, start_time + interval '2 hours', end_time, 'EACH', 1 from public.shifts where id = $1`, [s]);
    await db.query(`select public.resolve_segments($1)`, [s]);
    assert.deepEqual(await lines(s), [{ i: 'ALT', u: 2 }, { i: 'EACH', u: 1 }]);
    await db.query(`update public.shift_billing b set attend_start = s.start_time, attend_end = s.start_time + interval '90 minutes' from public.shifts s where s.id = b.shift_id and s.id = $1`, [s]);
    await db.query(`select public.resolve_segments($1)`, [s]);
    assert.deepEqual(await lines(s), [{ i: 'ALT', u: 1.5 }]);
    await db.query(`update public.shift_billing set attendance = 'absent', attend_start = null, attend_end = null where shift_id = $1`, [s]);
    await db.query(`select public.resolve_segments($1)`, [s]);
    assert.deepEqual(await lines(s), []);
  });

  test('forecasts count a morning-after block on the next day', async () => {
    const d = day(monday() + 4); // Friday: the block falls on Saturday, after the fund ends
    const f = await rpc(OFFICE, 'save_fund', { client_id: client(2), name: 'Core', starts_on: day(1), expires_on: d, amount: 600 });
    const id = typeof f === 'string' ? f : (await one(`select id from public.client_funds where client_id = $1`, [client(2)])).id;
    const ask = (next_day) => rpc(OFFICE, 'fund_forecast', { client_id: client(2), fund_id: id, dates: [d], ratio: '1:1', blocks: [{ start_time: '09:00', end_time: '10:00', item_number: 'WD', next_day }] });
    const [same, next] = [JSON.stringify(await ask(false)), JSON.stringify(await ask(true))];
    assert.notEqual(same, next);
  });
});

describe('matching', () => {
  test('someone booked shows as booked even where double booking is allowed; hour limits count', async () => {
    const d = day(monday() + 2);
    await book(d, { worker_ids: [CG[0]] });
    const times = await one(`select start_time s, end_time e from public.shifts where date = $1`, [d]);
    const find = async (n) => (await rows(OFFICE, 'match_staff', [client(1)], [times.s], [times.e], null, null)).find((m) => m.caregiver_id === CG[n]);
    await db.exec(`update public.organisation set allow_staff_overlap = true`);
    assert.equal((await find(0)).clashes, 1);
    await db.exec(`update public.organisation set allow_staff_overlap = false`);
    assert.equal((await find(1)).over_hours, false);
    await db.query(`update public.caregivers set max_weekly_hours = 2 where id = $1`, [CG[1]]);
    assert.equal((await find(1)).over_hours, true);
    await db.query(`update public.caregivers set max_weekly_hours = null where id = $1`, [CG[1]]);
  });

  test('an open shift taken back to draft disappears for staff; care cover can be offered, billing-only cannot', async () => {
    const s = await book(day(monday() + 7));
    await rpc(OFFICE, 'post_shifts', [s], {});
    assert.equal((await rows(U[0], 'open_shifts_for_me')).length, 1);
    await db.query(`update public.shifts set published = false where id = $1`, [s]);
    assert.equal((await rows(U[0], 'open_shifts_for_me')).length, 0);
    assert.equal((await as(db, U[0], () => db.query(`select id from public.shifts where id = $1`, [s]))).rows.length, 0);
    await rejects(rpc(U[0], 'apply_for_shift', s), /unavailable/);
    await rpc(OFFICE, 'unpost_shift', s);
    await rpc(OFFICE, 'set_billing_mode', [s], 'billing');
    await rejects(rpc(OFFICE, 'post_shifts', [s], {}), /billing_only/);
    assert.equal((await rows(OFFICE, 'suggest_staff', s, 5)).length, 0);
  });
});

describe('family portal', () => {
  test('drafts and billing-only shifts stay in the office', async () => {
    const d = day(monday() + 8);
    const s = await book(d);
    const seen = async () => (await rpc(FAM, 'portal_visits', client(1), null, null, null, 100)).some((v) => v.id === s);
    assert.equal(await seen(), true);
    await db.query(`update public.shifts set published = false where id = $1`, [s]);
    assert.equal(await seen(), false);
    await db.query(`update public.shifts set start_time = start_time + interval '1 hour', end_time = end_time + interval '1 hour' where id = $1`, [s]);
    assert.equal((await q(`select 1 from public.notifications where user_id = $1 and type = 'visit_changed' and data->>'shift_id' = $2`, [FAM, s])).length, 0);
    await rejects(rpc(FAM, 'portal_request', { client_id: client(1), kind: 'cancel', shift_id: s, note: 'Away' }), /not_found/);
    await db.query(`update public.shifts set published = true where id = $1`, [s]);
    await rpc(OFFICE, 'set_billing_mode', [s], 'billing');
    assert.equal(await seen(), false);
    // It runs all day beside the real visits, so it must not block a request.
    assert.ok(await rpc(FAM, 'portal_request', { client_id: client(1), kind: 'new', date: d, start: '11:00', end: '12:00' }));
  });

  test('a visit the family asked for is published straight away; the next draft is not', async () => {
    await db.exec(`update public.organisation set draft_rostering = true`);
    const r = await rpc(FAM, 'portal_request', { client_id: client(1), kind: 'new', date: day(monday() + 9), start: '13:00', end: '15:00' });
    const s = await rpc(OFFICE, 'decide_request', r, true, null, true);
    const pub = async (id) => (await one(`select published p from public.shifts where id = $1`, [id])).p;
    assert.equal(await pub(s), true);
    assert.equal(await pub(await book(day(monday() + 10))), false);
    await db.exec(`update public.organisation set draft_rostering = false`);
  });

  test('family logins learn nothing about pay, clashes or staff chat', async () => {
    const s = await one(`select s.id, s.start_time a, s.end_time b from public.shifts s join public.shift_workers w on w.shift_id = s.id limit 1`);
    assert.equal(await rpc(FAM, 'compute_worker_pay', s.id, CG[0], 3), null);
    assert.equal(await rpc(FAM, 'worker_clash', CG[0], s.a, s.b, null), null);
    assert.equal(await rpc(FAM, 'worker_overlap', CG[0], s.a, s.b, null), null);
    assert.ok(await rpc(OFFICE, 'worker_overlap', CG[0], s.a, s.b, null));
    await db.exec(`insert into public.chat_channels (name, kind, is_private) values ('Everyone', 'channel', false)`);
    assert.equal((await as(db, FAM, () => db.query(`select id from public.chat_channels`))).rows.length, 0);
    assert.ok((await as(db, U[0], () => db.query(`select id from public.chat_channels`))).rows.length > 0);
  });
});
