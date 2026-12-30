// Family portal: what relatives can and cannot reach, requests, notifications, NDIS claims. Run: npm run test:db
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as } from './harness.mjs';

const OFFICE = '00000000-0000-0000-0000-0000000000a2', FAM = '00000000-0000-0000-0000-0000000000f1', FAM2 = '00000000-0000-0000-0000-0000000000f2';
const U = [1, 2].map((n) => `00000000-0000-0000-0000-0000000000b${n}`), CG = [1, 2].map((n) => `10000000-0000-0000-0000-0000000000b${n}`);
const K = '30000000-0000-0000-0000-0000000000f1', K2 = '30000000-0000-0000-0000-0000000000f2';
const client = (n) => `20000000-0000-0000-0000-00000000000${n}`;
let db, today;
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const arg = (a) => (a !== null && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a);
const rpc = (user, fn, ...args) => as(db, user, async () => Object.values((await db.query(`select * from public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args.map(arg))).rows[0] ?? {})[0]);
const rejects = (p, re) => assert.rejects(p, (e) => (re.test(e.message) ? true : (console.error('got:', e.message), false)));
const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const book = async (c, date, o = {}) => (await rpc(OFFICE, 'create_shifts', { client_ids: [c].flat(), worker_ids: [CG[0]], date, blocks: [{ start_time: '09:00', end_time: '11:00' }], ratio: '1:1', ...o })).shift_ids[0];
const ask = (o, user = FAM) => rpc(user, 'portal_request', { client_id: client(1), kind: 'new', date: day(10), start: '13:00', end: '15:00', ...o });
const inbox = (u, type) => q(`select * from public.notifications where user_id = $1 and type = $2 order by "timestamp"`, [u, type]);

before(async () => {
  db = await createDb();
  await db.exec(`
    insert into auth.users (id, email) values ('${OFFICE}','o@x.test'),('${FAM}','sam@x.test'),('${FAM2}','kim@x.test'),${U.map((u, i) => `('${u}','w${i}@x.test')`)};
    insert into public.profiles (id,email,first_name,role) values ('${OFFICE}','o@x.test','Olly','office'),${U.map((u, i) => `('${u}','w${i}@x.test','W${i}','caregiver')`)};
    insert into public.caregivers (id,user_id,name,email,about) values ${CG.map((c, i) => `('${c}','${U[i]}','Worker ${i + 1}','w${i}@x.test','Hello')`)};
    insert into public.clients (id,first_name,last_name,email,address,ndis_number) select ('20000000-0000-0000-0000-00000000000' || n)::uuid, 'Client', n::text, n || '@x.test', n || ' Test St', '43000000' || n from generate_series(1, 4) n;
    insert into public.family_contacts (id,user_id,email,full_name) values ('${K}','${FAM}','sam@x.test','Sam Family'),('${K2}','${FAM2}','kim@x.test','Kim Other');
    insert into public.family_links (contact_id, client_id) values ('${K}','${client(1)}'),('${K}','${client(4)}'),('${K2}','${client(2)}');
    insert into public.wall_posts (author_id, author_name, content) values ('x','Olly','Staff only');
    update public.organisation set default_geofence_required = false, require_note_on_end = false;
  `);
  today = (await one(`select public.today_local()::text as d`)).d;
  await rpc(U[0], 'get_or_create_dm', OFFICE);
});

describe('access', () => {
  test('a family login reads no table or view directly, and cannot chat', async () => {
    await book(client(1), day(20));
    const names = (await q(`select c.relname as n from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v')`)).map((r) => r.n);
    const seen = [];
    await as(db, FAM, async () => {
      for (const n of names) {
        const r = await db.query(`select * from public."${n}" limit 1`).catch((e) => { if (!/permission denied/.test(e.message)) throw e; return { rows: [] }; });
        if (r.rows.length) seen.push(n);
      }
    });
    assert.deepEqual(seen.filter((n) => n !== 'notifications'), ['organisation_public']);
    const s = await one(`select id from public.shifts limit 1`);
    await rejects(rpc(FAM, 'get_or_create_dm', OFFICE), /for staff|not_found|forbidden/);
    await rejects(rpc(FAM, 'create_channel', 'x', 'group', [OFFICE]), /for staff/);
    await rejects(rpc(FAM, 'shifts_in_scope', s.id, 'this'), /permission denied/);
    await rejects(rpc(FAM, 'cancel_shifts', [s.id]), /forbidden/);
    assert.equal(await rpc(FAM, 'compute_worker_pay', s.id, CG[0], 2), null);
    assert.equal(await rpc(FAM, 'worker_clash', CG[0], `${day(0)}T00:00:00Z`, `${day(60)}T00:00:00Z`), null);
    assert.ok(await rpc(OFFICE, 'worker_clash', CG[0], `${day(0)}T00:00:00Z`, `${day(60)}T00:00:00Z`));
  });

  test('staff and office still read what they did', async () => {
    for (const t of ['organisation', 'shift_types', 'wall_posts', 'staff_directory', 'support_items']) for (const u of [OFFICE, U[0]]) assert.ok((await as(db, u, () => db.query(`select 1 from public.${t} limit 1`))).rows.length || t === 'support_items', `${u} ${t}`);
  });

  test('only linked clients, only while active and not archived', async () => {
    const h = await rpc(FAM, 'portal_home');
    assert.deepEqual(h.clients.map((c) => c.id), [client(1), client(4)]);
    for (const fn of ['portal_visits', 'portal_staff', 'portal_requests']) await rejects(rpc(FAM, fn, client(2)), /not given you access/);
    await rejects(rpc(FAM, 'portal_goals', client(1)), /not given you access/);
    assert.equal(await rpc(OFFICE, 'portal_home'), null);
    await db.query(`update public.family_contacts set active = false where id = $1`, [K]);
    assert.equal(await rpc(FAM, 'portal_home'), null);
    await rejects(rpc(FAM, 'portal_visits', client(1)), /access/);
    await db.query(`update public.family_contacts set active = true where id = $1`, [K]);
    await db.query(`update public.clients set archived_at = now() where id = $1`, [client(4)]);
    assert.equal((await rpc(FAM, 'portal_home')).clients.length, 1);
  });

  test('a visit of another client cannot be opened through your own', async () => {
    const other = await book(client(2), day(21));
    assert.equal(await rpc(FAM, 'portal_visit', client(1), other), null);
    await rejects(ask({ kind: 'cancel', shift_id: other, note: 'x' }), /no longer exists/);
    await rejects(ask({ kind: 'message', shift_id: other, note: 'x' }), /no longer exists/);
  });

  test('staff emails cannot be invited, and only the office manages access', async () => {
    const add = (u, email) => as(db, u, () => db.query(`insert into public.family_contacts (email, full_name) values ($1, 'X')`, [email]));
    await rejects(add(OFFICE, 'w0@x.test'), /staff login/);
    await rejects(add(U[0], 'new@x.test'), /row-level security/);
    await rejects(add(FAM, 'new@x.test'), /row-level security/);
    await rejects(as(db, OFFICE, () => db.query(`select * from public.family_tokens`)), /permission denied/);
    assert.equal((await as(db, FAM, () => db.query(`update public.family_links set see_notes = true`))).affectedRows, 0);
  });
});

describe('visits', () => {
  test('notes and files stay hidden until allowed, and never show another client’s', async () => {
    const s = await book([client(1), client(2)], day(5), { ratio: '1:2' });
    await db.query(`insert into public.shift_notes (shift_id, client_id, caregiver_id, note, category) values ($1,$2,$4,'Good day','general'),($1,$2,$4,'Staff only','handover'),($1,$3,$4,'About two','general')`, [s, client(1), client(2), CG[0]]);
    await db.query(`insert into public.shift_tasks (shift_id, label) values ($1, 'Help client 2')`, [s]);
    const file = (c, n, u = U[0], cg = CG[0]) => as(db, u, () => db.query(`insert into public.visit_files (shift_id, client_id, caregiver_id, path, name, mime, size_bytes) values ($1::uuid,$2,$4,$1::text||'/family/'||$3,$3,'image/jpeg',10)`, [s, c, n, cg]));
    await file(client(1), 'a.jpg'); await file(client(2), 'b.jpg');
    await rejects(file(client(1), 'c.jpg', U[1], CG[1]), /row-level security/);
    await rejects(file(client(3), 'c.jpg'), /foreign key/);
    let v = await rpc(FAM, 'portal_visit', client(1), s);
    assert.deepEqual([v.notes, v.files, v.tasks, v.shared], [[], [], [], true]);
    const canRead = (path) => rpc(FAM, 'family_file', path);
    assert.equal(await canRead(`${s}/family/a.jpg`), false);
    await db.query(`update public.family_links set see_notes = true, see_files = true where contact_id = $1`, [K]);
    v = await rpc(FAM, 'portal_visit', client(1), s);
    assert.deepEqual(v.notes.map((n) => n.text), ['Good day']);
    assert.deepEqual(v.files.map((f) => f.name), ['a.jpg']);
    assert.deepEqual([await canRead(`${s}/family/a.jpg`), await canRead(`${s}/family/b.jpg`)], [true, false]);
    assert.ok(!JSON.stringify(v).includes('About two') && !('pay' in v));
  });

  test('pages run newest first without gaps', async () => {
    for (let i = 30; i < 35; i++) await book(client(1), day(i));
    const all = await rpc(FAM, 'portal_visits', client(1), null, null, null, 100), seen = [];
    for (let last = null; ;) { const page = await rpc(FAM, 'portal_visits', client(1), null, null, last, 3); if (!page.length) break; seen.push(...page.map((v) => v.id)); last = page.at(-1).id; }
    assert.deepEqual(seen, all.map((v) => v.id));
    assert.ok(all.every((v, i) => !i || v.start_time <= all[i - 1].start_time));
  });

  test('the team shows who supports them, without staff the client asked not to have', async () => {
    assert.deepEqual((await rpc(FAM, 'portal_staff', client(1))).map((w) => w.name), ['Worker 1']);
    await db.query(`insert into public.client_caregivers (client_id, caregiver_id) values ($1, $2)`, [client(1), CG[1]]);
    assert.equal((await rpc(FAM, 'portal_staff', client(1))).length, 2);
    await db.query(`insert into public.client_excluded_staff (client_id, caregiver_id) values ($1, $2)`, [client(1), CG[1]]);
    assert.equal((await rpc(FAM, 'portal_staff', client(1))).length, 1);
    await db.query(`delete from public.client_excluded_staff`);
  });

  test('thanks reach the staff member once', async () => {
    const s = await book(client(1), day(6));
    await rejects(rpc(FAM, 'portal_thank', client(1), s, true), /finished/);
    await db.query(`update public.shifts set status = 'Completed' where id = $1`, [s]);
    for (const on of [true, false, true]) await rpc(FAM, 'portal_thank', client(1), s, on);
    assert.equal((await inbox(U[0], 'thanks')).length, 1);
    assert.equal((await rpc(FAM, 'portal_visit', client(1), s)).thanked, true);
  });
});

describe('requests', () => {
  test('bad times, overlaps and strangers are refused', async () => {
    await rejects(ask({ start: '15:00', end: '13:00' }), /after the start/);
    await rejects(ask({ date: day(-1) }), /future/);
    await rejects(ask({ date: day(20), start: '10:00', end: '12:00' }), /overlap: /);
    await rejects(ask({ client_id: client(2) }), /access/);
    await rejects(ask({ kind: 'cancel', shift_id: await book(client(1), day(41)), note: ' ' }), /say why/);
    await db.query(`update public.family_links set can_request = false where contact_id = $1`, [K]);
    await rejects(ask(), /access/);
    await db.query(`update public.family_links set can_request = true where contact_id = $1`, [K]);
  });

  test('an approved request becomes a shift with its staff, tasks and address', async () => {
    const type = (await one(`select id from public.shift_types where name = 'Personal care'`)).id;
    const id = await ask({ shift_type_id: type, caregiver_id: CG[0], address: '9 Park Rd', tasks: [{ label: 'Shower', mandatory: true }], note: 'Side door' });
    assert.equal((await inbox(OFFICE, 'service_request')).length, 1);
    await rejects(rpc(U[0], 'decide_request', id, true), /forbidden/);
    await rejects(rpc(FAM, 'decide_request', id, true), /forbidden/);
    const s = await rpc(OFFICE, 'decide_request', id, true);
    const v = await rpc(FAM, 'portal_visit', client(1), s);
    assert.deepEqual([v.type, v.address, v.staff[0].name, v.tasks], ['Personal care', '9 Park Rd', 'Worker 1', [{ label: 'Shower', mandatory: true, done: false }]]);
    assert.match((await inbox(FAM, 'request_update')).at(-1).title, /approved/);
    await rejects(rpc(OFFICE, 'decide_request', id, true), /already answered/);
  });

  test('a change lists what is different and is applied; the asker is told once', async () => {
    const s = await book(client(1), day(45));
    const same = { kind: 'change', shift_id: s, date: day(45), start: '09:00', end: '11:00' };
    await rejects(ask(same), /nothing is different/);
    const id = await ask({ ...same, start: '10:00', end: '12:00', caregiver_id: CG[1] });
    await rejects(ask({ kind: 'cancel', shift_id: s, note: 'x' }), /already waiting/);
    assert.deepEqual((await rpc(FAM, 'portal_requests', client(1)))[0].changes.map((c) => c.field), ['Time', 'Staff']);
    const before = (await inbox(FAM, 'visit_changed')).length;
    await rpc(OFFICE, 'decide_request', id, true, 'Done');
    const v = await rpc(FAM, 'portal_visit', client(1), s);
    assert.deepEqual(v.staff.map((x) => x.name), ['Worker 2']);
    assert.equal((await one(`select to_char(start_time at time zone public.org_tz(), 'HH24:MI') t from public.shifts where id = $1`, [s])).t, '10:00');
    assert.equal((await inbox(FAM, 'visit_changed')).length, before);
  });

  test('declining needs a reply; withdrawing frees the visit; shared visits only lose this client', async () => {
    const s = await book([client(1), client(2)], day(50), { ratio: '1:2' });
    const first = await ask({ kind: 'cancel', shift_id: s, note: 'Away' });
    await rejects(rpc(OFFICE, 'decide_request', first, false), /write a reply/);
    await rejects(rpc(FAM2, 'portal_withdraw', first), /already answered/);
    await rpc(FAM, 'portal_withdraw', first);
    await rpc(OFFICE, 'decide_request', await ask({ kind: 'cancel', shift_id: s, note: 'Away' }), true);
    assert.deepEqual((await q(`select client_id from public.shift_clients where shift_id = $1`, [s])).map((r) => r.client_id), [client(2)]);
    assert.equal((await one(`select status from public.shifts where id = $1`, [s])).status, 'Scheduled');
    const alone = await book(client(1), day(51));
    await rpc(OFFICE, 'decide_request', await ask({ kind: 'cancel', shift_id: alone, note: 'Away' }), true);
    assert.equal((await rpc(FAM, 'portal_visit', client(1), alone)).state, 'cancelled');
    const g = await book([client(1), client(2)], day(52), { ratio: '1:2' }), c = await ask({ kind: 'change', shift_id: g, date: day(52), start: '10:00', end: '11:00' });
    await rejects(rpc(OFFICE, 'decide_request', c, true), /shared: /);
    await rpc(OFFICE, 'decide_request', c, true, null, false);
  });
});

describe('notifications', () => {
  test('several visits changed together make one notification; silenced kinds make none', async () => {
    const ids = [await book(client(1), day(60)), await book(client(1), day(61)), await book(client(1), day(62))], before = (await inbox(FAM, 'visit_changed')).length;
    await rpc(OFFICE, 'cancel_shifts', ids.slice(0, 2), 'Storm');
    const got = (await inbox(FAM, 'visit_changed')).slice(before);
    assert.deepEqual(got.map((n) => n.title), ['2 visits changed']);
    await rpc(FAM, 'portal_save_profile', { muted: ['visit_changed', 'nonsense'] });
    await rpc(OFFICE, 'cancel_shifts', [ids[2]], 'Storm');
    assert.equal((await inbox(FAM, 'visit_changed')).length, before + 1);
    assert.deepEqual((await rpc(FAM, 'portal_home')).me.muted, ['visit_changed']);
  });

  test('a visit coming up is mentioned once, even after it is deleted', async () => {
    await book(client(1), day(2)); await rpc(FAM, 'portal_home');
    const n = (await inbox(FAM, 'visit_upcoming')).length;
    assert.ok(n >= 1);
    await as(db, FAM, () => db.query(`delete from public.notifications where type = 'visit_upcoming'`));
    await rpc(FAM, 'portal_home');
    assert.equal((await inbox(FAM, 'visit_upcoming')).length, 0);
  });

  test('a profile photo must be their own upload', async () => {
    await rejects(rpc(FAM, 'portal_save_profile', { avatar_url: 'https://evil.test/x.png' }), /upload a photo/);
    await rpc(FAM, 'portal_save_profile', { avatar_url: `https://p.supabase.co/storage/v1/object/public/avatars/${FAM}/a.jpg`, full_name: 'Sam F' });
  });
});

test('NDIS claims are matched by number, updated when imported again, and office only', async () => {
  const row = { ndis_number: '430 000 001', claim_number: 'C1', support_item: '01_011', claimed: 100, paid: 0, status: 'rejected', service_from: day(-9), reason: 'Insufficient funds' };
  const r = await rpc(OFFICE, 'import_ndis_claims', JSON.stringify([row, { ...row, claim_number: 'C2', ndis_number: '999' }]));
  assert.deepEqual(r, { saved: 1, unmatched: ['999'] });
  await rpc(OFFICE, 'import_ndis_claims', JSON.stringify([{ ...row, status: 'paid', paid: 100, reason: null }]));
  assert.deepEqual((await q(`select status, paid::float, reason from public.ndis_claims`)), [{ status: 'paid', paid: 100, reason: null }]);
  await rejects(rpc(U[0], 'import_ndis_claims', JSON.stringify([row])), /forbidden/);
  await rejects(rpc(FAM, 'import_ndis_claims', JSON.stringify([row])), /forbidden/);
});
