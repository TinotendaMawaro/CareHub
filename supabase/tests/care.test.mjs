// Need to know, facilities, care plans and client messages. Run: npm run test:db
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as } from './harness.mjs';

const OFFICE = '00000000-0000-0000-0000-0000000000a2', WORKER = '00000000-0000-0000-0000-0000000000b1', OTHER = '00000000-0000-0000-0000-0000000000b2';
const CG = '10000000-0000-0000-0000-0000000000b1', CG2 = '10000000-0000-0000-0000-0000000000b2';
const client = (n) => `20000000-0000-0000-0000-00000000000${n}`;
let db, today;
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const rpc = (user, fn, args = []) => as(db, user, async () => {
  const r = await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args.map((a) => (a !== null && typeof a === 'object' && !(Array.isArray(a) && typeof a[0] !== 'object') ? JSON.stringify(a) : a)));
  return r.rows[0]?.r;
});
const office = (fn, ...args) => rpc(OFFICE, fn, args), worker = (fn, ...args) => rpc(WORKER, fn, args);
const rejects = (p, re) => assert.rejects(p, (e) => (re.test(e.message) ? true : (console.error('got:', e.message), false)));
const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const site = async (name, o = {}) => (await one(`insert into public.sites (name, address, lat, lng, parent_id) values ($1, $2, $3, $4, $5) returning id`, [name, o.address ?? '1 House St', o.lat ?? null, o.lng ?? null, o.parent ?? null])).id;
const book = async (c, date, o = {}) => (await office('create_shifts', { client_ids: [c], worker_ids: [CG], date, blocks: [{ start_time: '09:00', end_time: '12:00' }], allow_overlap: true, ...o })).shift_ids[0];
/** A shift under way now, started by the worker. */
const live = async (c, o = {}) => {
  const id = await book(c, today, o);
  await db.query(`update public.shifts set start_time = now() - interval '1 hour', end_time = now() + interval '1 hour' where id = $1`, [id]);
  await db.query(`update public.shift_workers set clock_in_time = now() - interval '1 hour' where shift_id = $1`, [id]);
  return id;
};
const end = (id) => worker('end_shift', id, null, null, 0);
const tasks = async (id) => (await q(`select label from public.shift_tasks where shift_id = $1 order by sort`, [id])).map((r) => r.label);

before(async () => {
  db = await createDb();
  await db.exec(`
    insert into auth.users (id, email) values ('${OFFICE}','o@x.test'),('${WORKER}','w@x.test'),('${OTHER}','w2@x.test');
    insert into public.profiles (id,email,first_name,last_name,role) values ('${OFFICE}','o@x.test','Olly','Office','office'),('${WORKER}','w@x.test','Wendy','One','caregiver'),('${OTHER}','w2@x.test','Will','Two','caregiver');
    insert into public.caregivers (id,user_id,name,email) values ('${CG}','${WORKER}','Wendy One','w@x.test'),('${CG2}','${OTHER}','Will Two','w2@x.test');
    insert into public.clients (id,first_name,last_name,email,phone) select ('20000000-0000-0000-0000-00000000000' || n)::uuid, 'Client', n::text, n || '@x.test', '0400 111 00' || n from generate_series(1, 9) n;
    update public.organisation set default_geofence_required = false, require_note_on_end = false;
  `);
  today = (await one(`select public.today_local()::text as d`)).d;
});

describe('need to know', () => {
  test('reading it is recorded for that worker only', async () => {
    const id = await book(client(1), day(1));
    await worker('read_need_to_know', id);
    assert.ok((await one(`select need_to_know_read_at as r from public.shift_workers where shift_id = $1`, [id])).r);
    await rejects(rpc(OTHER, 'read_need_to_know', [id]), /not_assigned/);
  });
});

describe('facilities', () => {
  test('one level of sub facilities; staff cannot change anything', async () => {
    const a = await site('Main'), b = await site('Wing', { parent: a });
    await rejects(site('Room', { parent: b }), /sub facility/);
    await rejects(db.query(`update public.sites set parent_id = $1 where id = $2`, [await site('Else'), a]), /sub facility/);
    for (const t of ['site_closures', 'site_clients', 'site_staff', 'site_tasks', 'site_forms', 'care_plans', 'care_entries', 'client_messages']) {
      assert.equal((await as(db, WORKER, () => db.query(`select * from public.${t}`))).rows.length, 0, t);
    }
    await rejects(worker('set_shift_site', [], a), /forbidden/);
    await rejects(worker('save_site_tasks', a, [{ label: 'x' }]), /forbidden/);
  });

  test('tasks follow the facility onto shifts, and the shift\'s own tasks stay', async () => {
    const main = await site('Tasks main'), wing = await site('Tasks wing', { parent: main }), other = await site('Tasks other');
    await office('save_site_tasks', main, [{ label: 'Check fridge', mandatory: true }]);
    await office('save_site_tasks', wing, [{ label: 'Lock windows' }]);
    await office('save_site_tasks', other, [{ label: 'Feed the cat' }]);
    const id = await book(client(1), day(2), { site_id: wing });
    assert.deepEqual((await tasks(id)).sort(), ['Check fridge', 'Lock windows']);
    await office('set_shift_details', [id], { tasks: [{ label: 'Own task' }, { label: 'Check fridge' }, { label: 'Lock windows' }] });
    await db.query(`update public.shift_tasks set done_at = now() where shift_id = $1 and label = 'Lock windows'`, [id]);
    assert.equal(await office('set_shift_site', [id], other), 1);
    assert.deepEqual((await tasks(id)).sort(), ['Feed the cat', 'Lock windows', 'Own task']);
    // changing the list only reaches booked shifts when asked
    await office('save_site_tasks', other, [{ label: 'Water plants' }], false);
    assert.ok(!(await tasks(id)).includes('Water plants'));
    assert.ok((await office('save_site_tasks', other, [{ label: 'Water plants' }, { label: 'Bins' }], true)) >= 1);
    assert.ok((await tasks(id)).includes('Bins') && (await tasks(id)).includes('Own task'));
    await office('set_shift_site', [id], null);
    assert.deepEqual((await tasks(id)).sort(), ['Feed the cat', 'Lock windows', 'Own task']);
  });

  test('the location check uses the facility unless the client\'s address is kept', async () => {
    const s = await site('Geo', { lat: -33.1, lng: 151.1 });
    await db.query(`update public.clients set lat = -34, lng = 150 where id = $1`, [client(2)]);
    const id = await book(client(2), day(3), { site_id: s });
    const label = async (x) => (await one(`select label from public.shift_geofence_target($1)`, [x])).label;
    assert.equal(await label(id), 'Geo');
    await office('set_shift_site', [id], s, false);
    assert.equal(await label(id), 'Client 2');
    const half = await office('split_shift', id, (await one(`select start_time + interval '1 hour' as t from public.shifts where id = $1`, [id])).t);
    assert.equal(await label(half), 'Client 2');
  });

  test('documents reach only staff rostered at the facility', async () => {
    const main = await site('Docs main'), wing = await site('Docs wing', { parent: main });
    const add = (t, vis) => as(db, OFFICE, () => db.query(`insert into public.documents (title, category, site_id, file_path, file_name, visible_to_staff) values ($1, 'Facility', $2, $1, 'f.pdf', $3)`, [t, main, vis]));
    await add('Fire plan', true); await add('Lease', false);
    const seen = async (u) => (await as(db, u, () => db.query(`select title from public.documents where site_id is not null`))).rows.map((r) => r.title);
    assert.deepEqual(await seen(WORKER), []);
    await book(client(3), day(1), { site_id: wing });
    assert.deepEqual(await seen(WORKER), ['Fire plan']);
    assert.deepEqual(await seen(OTHER), []);
    await rejects(as(db, WORKER, () => db.query(`insert into public.documents (title, caregiver_id, site_id, file_path, file_name) values ('x', $1, $2, 'p', 'f')`, [CG, main])), /./);
  });

  test('forms: added later still appear, required ones block clock-out, answers survive changes', async () => {
    const s = await site('Forms');
    const id = await live(client(4), { site_id: s });
    const form = (await one(`insert into public.site_forms (site_id, title, mandatory, questions, created_at) values ($1, 'Handover', true, $2, now() + interval '1 second') returning id`, [s, JSON.stringify([{ key: 'a', label: 'All safe?', type: 'yes_no', required: true }, { key: 'b', label: 'Notes', type: 'text' }])])).id;
    let f = (await worker('shift_forms', id))[0];
    assert.equal(f.added_later, true); assert.equal(f.response, null);
    await rejects(rpc(OTHER, 'shift_forms', [id]), /forbidden/);
    await rejects(end(id), /forms_required.*Handover/);
    await rejects(worker('submit_shift_form', id, form, { b: 'hi' }), /All safe/);
    await worker('submit_shift_form', id, form, { a: 'Yes' });
    await db.query(`update public.site_forms set active = false where id = $1`, [form]);
    f = (await office('shift_forms', id))[0];
    assert.equal(f.id, null); assert.equal(f.response.answers[0].value, 'Yes'); assert.equal(f.response.by, 'Wendy One');
    await end(id);
  });

  test('timesheet totals can be limited to facilities, sub facilities included', async () => {
    const main = await site('Pay main'), wing = await site('Pay wing', { parent: main });
    await db.query(`insert into public.pay_periods (period_start, period_end) values ('2027-05-03', '2027-05-16')`);
    const p = (await one(`select id from public.pay_periods where period_start = '2027-05-03'`)).id;
    const a = await book(client(5), '2027-05-04', { site_id: wing }); await book(client(5), '2027-05-05', { site_id: main }); await book(client(5), '2027-05-06');
    await office('approve_shift', a, true);
    const r = (await as(db, OFFICE, () => db.query(`select * from public.timesheet_site_totals($1, $2)`, [p, [main]]))).rows;
    assert.deepEqual([r.length, r[0].shifts, r[0].pending, Number(r[0].hours)], [1, 1, 1, 3]);
  });
});

describe('care plans', () => {
  const plan = (c, o = {}) => office('save_care_plan', { client_id: c, title: 'Plan', start_date: day(-5), end_date: day(60), ...o });
  const fill = async (id, o = {}) => as(db, OFFICE, async () => {
    const f = (await db.query(`insert into public.care_plan_focus (plan_id, name) values ($1, 'Mobility') returning id`, [id])).rows[0].id;
    const g = (await db.query(`insert into public.care_plan_goals (plan_id, focus_id, name, tracking, comment_required) values ($1, $2, 'Walk daily', $3, $4) returning id`, [id, f, o.tracking ?? 'percent', o.comment ?? false])).rows[0].id;
    const t = (await db.query(`insert into public.care_plan_tasks (plan_id, goal_id, name, mandatory, allow_multiple, weekdays, times) values ($1, $2, 'Stretch', $3, $4, $5, $6) returning id`, [id, g, o.mandatory ?? false, o.multiple ?? false, o.weekdays ?? [], o.times ?? []])).rows[0].id;
    return { f, g, t };
  });
  const row = (id) => one(`select status, start_date::text as a, end_date::text as b, review_date::text as r, reviewed_by from public.care_plans where id = $1`, [id]);

  test('a draft stays private until enabled, and needs a goal', async () => {
    const id = await plan(client(1));
    await rejects(office('enable_care_plan', id), /at least one goal/);
    await rejects(plan(client(1), { end_date: day(-6) }), /before the start/);
    await rejects(plan(client(1), { review_date: day(99) }), /review date/);
    const p = await fill(id);
    const s = await live(client(1));
    assert.deepEqual(await worker('shift_care', s), []);
    await office('enable_care_plan', id);
    const c = await worker('shift_care', s);
    assert.equal(c[0].tasks[0].name, 'Stretch'); assert.equal(c[0].goals[0].focus, 'Mobility');
    await rejects(office('save_care_plan', { id, title: 'x', start_date: day(1), end_date: day(2) }), /only a draft/);
    await rejects(as(db, OFFICE, () => db.query(`delete from public.care_plan_goals where id = $1`, [p.g])), /in_use/);
    await rejects(as(db, OFFICE, () => db.query(`update public.care_plans set status = 'archived' where id = $1`, [id])), /permission denied/);
    await rejects(worker('save_care_plan', { client_id: client(1) }), /forbidden/);
  });

  test('overlaps are explained, then resolved: covered archived, earlier shortened, later delayed', async () => {
    const mk = async (a, b) => { const id = await plan(client(2), { start_date: day(a), end_date: day(b), title: `${a}-${b}` }); await fill(id); return id; };
    const early = await mk(-20, 10), inside = await mk(20, 25), late = await mk(28, 90);
    for (const x of [early, inside, late]) await office('enable_care_plan', x);
    const n = await mk(5, 40);
    await rejects(office('enable_care_plan', n), /overlap/);
    const o = (await as(db, OFFICE, () => db.query(`select title, change from public.care_plan_overlaps($1)`, [n]))).rows;
    assert.deepEqual(o.map((x) => x.change), ['shorten', 'archive', 'delay']);
    await office('enable_care_plan', n, true);
    assert.equal((await row(early)).b, day(4)); assert.equal((await row(inside)).status, 'archived'); assert.equal((await row(late)).a, day(41));
    assert.equal((await as(db, OFFICE, () => db.query(`select * from public.care_plan_overlaps($1)`, [n]))).rows.length, 0);
    await rejects(as(db, OFFICE, () => db.query(`insert into public.care_plan_focus (plan_id, name) values ($1, 'x')`, [inside])), /plan_closed/);
  });

  test('copying the active plan brings its focus areas, goals and tasks', async () => {
    const id = await office('save_care_plan', { client_id: client(1), title: 'Next', start_date: day(61), end_date: day(120), copy_active: true });
    const n = async (t) => Number((await one(`select count(*) n from public.${t} where plan_id = $1`, [id])).n);
    assert.deepEqual([await n('care_plan_focus'), await n('care_plan_goals'), await n('care_plan_tasks')], [1, 1, 1]);
    await office('archive_care_plan', id);
    assert.equal(await row(id), undefined);
  });

  test('tasks show on the right days and times', async () => {
    const id = await plan(client(3)); const dow = new Date(`${day(7)}T00:00:00Z`).getUTCDay() || 7;
    const p = await fill(id, { weekdays: [dow], times: ['afternoon'] });
    await office('enable_care_plan', id);
    const names = async (date, block) => (await office('shift_care', await book(client(3), date, { blocks: [block] })))[0].tasks.length;
    const pm = { start_time: '11:00', end_time: '13:00' };
    assert.equal(await names(day(7), pm), 1);
    assert.equal(await names(day(7), { start_time: '09:00', end_time: '12:00' }), 0);
    assert.equal(await names(day(8), pm), 0);
    await db.query(`update public.care_plan_tasks set every_weeks = 2, weekdays = '{}' where id = $1`, [p.t]);
    assert.notEqual(await names(day(7), pm), await names(day(14), pm));
  });

  test('required tasks block clock-out; "could not do it" needs a reason; history is kept', async () => {
    const id = await plan(client(4)); const p = await fill(id, { mandatory: true, comment: true });
    await office('enable_care_plan', id);
    const s = await live(client(4));
    await rejects(end(s), /care_tasks_required.*Stretch/);
    await rejects(worker('record_care_task', s, p.t, 'not_done'), /note_required/);
    await rejects(rpc(OTHER, 'record_care_task', [s, p.t, 'done']), /not_assigned/);
    await worker('record_care_task', s, p.t, 'done'); await worker('record_care_task', s, p.t, 'not_done', 'Too tired');
    assert.equal((await q(`select * from public.care_entries where shift_id = $1`, [s])).length, 1);
    await rejects(worker('record_care_goal', s, p.g, 40), /note_required/);
    await rejects(worker('record_care_goal', s, p.g, 140, null, 'x'), /between 0 and 100/);
    await worker('record_care_goal', s, p.g, 40, null, 'Two laps');
    assert.equal((await one(`select progress from public.care_plan_goals where id = $1`, [p.g])).progress, 40);
    await end(s);
    await as(db, OFFICE, () => db.query(`delete from public.care_plan_tasks where id = $1`, [p.t]));
    assert.equal((await one(`select name from public.care_entries where shift_id = $1 and kind = 'task'`, [s])).name, 'Stretch');
  });

  test('a repeatable task keeps every answer', async () => {
    const id = await plan(client(5)); const p = await fill(id, { multiple: true }); await office('enable_care_plan', id);
    const s = await live(client(5));
    await worker('record_care_task', s, p.t, 'done', '8am'); await worker('record_care_task', s, p.t, 'done', '10am');
    assert.equal((await worker('shift_care', s))[0].tasks[0].entries.length, 2);
  });

  test('reviews are logged and flagged on the client list', async () => {
    const id = await plan(client(6), { review_date: day(3) }); await fill(id); await office('enable_care_plan', id);
    const flag = async () => (await as(db, OFFICE, () => db.query(`select care_issue from public.client_attention() where client_id = $1`, [client(6)]))).rows[0].care_issue;
    assert.match(await flag(), /review due/);
    await rejects(office('review_care_plan', id, today), /after today/);
    await office('review_care_plan', id, day(30));
    assert.equal(await flag(), null); assert.equal((await row(id)).reviewed_by, OFFICE);
    await office('review_care_plan', id, day(31), false);
    assert.equal((await row(id)).reviewed_by, null);
    assert.deepEqual((await q(`select action, detail->>'old_date' as o, detail->>'new_date' as n from public.care_plan_log where plan_id = $1 and action like '%review%' order by id`, [id])),
      [{ action: 'plan_reviewed', o: day(3), n: day(30) }, { action: 'review_date_changed', o: day(30), n: day(31) }]);
  });
});

describe('client messages', () => {
  const receive = async (...a) => { await db.exec('set role service_role'); try { return (await db.query(`select public.receive_client_sms($1, $2, $3) as r`, a)).rows[0].r; } finally { await db.exec('reset role'); } };
  const out = (c, batch) => db.query(`insert into public.client_messages (client_id, channel, direction, address, body, status, sent_by, batch_id) values ($1, 'sms', 'out', '+61400111001', 'Hi', 'sent', $2, $3)`, [c, OFFICE, batch]);

  test('replies are matched to the client, told to the sender, and never doubled', async () => {
    await out(client(1), '30000000-0000-0000-0000-000000000001');
    const id = await receive('+61400111001', 'Thanks', 'SM1');
    assert.equal((await one(`select client_id from public.client_messages where id = $1`, [id])).client_id, client(1));
    assert.equal(await receive('+61400111001', 'Thanks', 'SM1'), null);
    const n = await q(`select user_id, title from public.notifications where type = 'client_message'`);
    assert.deepEqual(n, [{ user_id: OFFICE, title: 'Text from Client 1' }]);
    const unknown = await receive('+61499999999', 'Who?', 'SM2');
    assert.equal((await one(`select client_id from public.client_messages where id = $1`, [unknown])).client_id, null);
    await office('mark_client_messages_read', client(1));
    assert.ok((await one(`select read_at from public.client_messages where id = $1`, [id])).read_at);
  });

  test('one send reaches a client once; nobody can write messages from the browser', async () => {
    const batch = '30000000-0000-0000-0000-000000000002';
    await out(client(2), batch);
    await rejects(out(client(2), batch), /duplicate key/);
    await rejects(as(db, OFFICE, () => db.query(`insert into public.client_messages (channel, direction, address, body, status) values ('sms', 'in', 'x', 'x', 'received')`)), /permission denied/);
    await rejects(office('receive_client_sms', '+61400111001', 'fake', 'SM9'), /permission denied/);
  });
});
