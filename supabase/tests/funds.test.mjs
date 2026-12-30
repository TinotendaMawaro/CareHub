// Client funds and the billing report. Run: npm run test:db
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as } from './harness.mjs';

const OFFICE = '00000000-0000-0000-0000-0000000000a2', WORKER = '00000000-0000-0000-0000-0000000000b1', CG = '10000000-0000-0000-0000-0000000000b1';
const client = (n) => `20000000-0000-0000-0000-00000000000${n}`;
let db;
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const rpc = (user, fn, args = []) => as(db, user, async () => {
  const r = await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args.map((a) => (a !== null && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a)));
  return r.rows[0].r;
});
const rejects = (p, re) => assert.rejects(p, (e) => (re.test(e.message) ? true : (console.error('got:', e.message), false)));
const office = (fn, ...args) => rpc(OFFICE, fn, args);
const fund = (client_id, o = {}) => office('save_fund', { client_id, name: 'Core', starts_on: '2027-03-01', expires_on: '2027-03-31', amount: 600, ...o });
// one 09:00-12:00 weekday shift is 3h at $60 = $180
const input = (clients, date, o = {}) => ({ client_ids: clients, worker_ids: [], date, support_family: 'community', blocks: [{ start_time: '09:00', end_time: '12:00' }], ...o });
const daily = (count, until) => ({ repeat: { freq: 'weekly', weekdays: [1, 2, 3, 4, 5], count, until } });
const book = async (clients, date, o) => (await office('create_shifts', input(clients, date, o))).shift_ids;
const summary = async (c) => as(db, OFFICE, async () => (await db.query(`select * from public.client_fund_summary($1)`, [c])).rows);
const balance = async (c, i = 0) => Number((await summary(c))[i].balance);
const billing = (s, c) => one(`select * from public.shift_billing where shift_id = $1 and client_id = $2`, [s, c]);
const report = (c, from = '2027-03-01', to = '2027-03-31') => office('client_billing_report', c, from, to);
const approve = (id) => office('approve_shift', id, true);

before(async () => {
  db = await createDb();
  await db.exec(`
    insert into auth.users (id, email) values ('${OFFICE}','o@x.test'),('${WORKER}','w@x.test');
    insert into public.profiles (id,email,first_name,last_name,role) values ('${OFFICE}','o@x.test','Olly','Office','office'),('${WORKER}','w@x.test','Wendy','One','caregiver');
    insert into public.caregivers (id,user_id,name,email,worker_level) values ('${CG}','${WORKER}','Wendy One','w@x.test','level_2');
    insert into public.clients (id,first_name,last_name,email,state) select ('20000000-0000-0000-0000-00000000000' || n)::uuid, 'Client', n::text, n || '@x.test', 'NSW' from generate_series(1, 9) n;
    insert into public.support_families (family_key,label) values ('community','Community access'),('sil','SIL');
    insert into public.support_items (item_number,name,family_key,time_band,ratio,unit,is_sleepover,support_category,price_national) values
      ('WD','Weekday day','community','weekday_day','1:1','Hour',false,1,60),('WE','Weekday evening','community','weekday_evening','1:1','Hour',false,1,66),
      ('ALT','Alternative','community','any','1:1','Hour',false,1,50),('SLP','Sleepover','sil','any','1:1','Each',true,1,300),('KM','Travel per km','sil','any','1:1','Each',false,2,1);
    update public.support_items set active = false where item_number in ('ALT','KM');
    insert into public.pay_rates (worker_level,time_band,hourly_rate,effective_from) values ('level_2','any',40,'2026-01-01');
  `);
});

describe('funds', () => {
  test('only the office can see or change funds and billing', async () => {
    await fund(client(9));
    await rejects(rpc(WORKER, 'save_fund', [{}]), /forbidden/);
    await rejects(rpc(WORKER, 'client_billing_report', [client(9), '2027-03-01', '2027-03-31']), /forbidden/);
    await rejects(rpc(WORKER, 'assign_fund', [[], client(9), null]), /forbidden/);
    for (const t of ['client_funds', 'client_fund_periods', 'shift_billing', 'client_billing_items', 'fund_ledger']) {
      assert.equal((await as(db, WORKER, () => db.query(`select * from public.${t}`))).rows.length, 0, t);
    }
    const [s] = await office('create_shifts', input([client(9)], '2027-03-02', { worker_ids: [CG] })).then((r) => r.shift_ids);
    assert.ok((await billing(s, client(9))) === undefined);
    assert.equal((await as(db, WORKER, () => db.query(`select * from public.shift_client_cost`))).rows[0]?.total ?? '0', '0');
    await rejects(as(db, OFFICE, () => db.query(`update public.client_funds set amount = 1`)), /permission denied/);
    await rejects(rpc(OFFICE, 'price_lines', [client(9), '2027-03-01T00:00Z', '2027-03-01T01:00Z', null, 'community', '1:1', false]), /permission denied/);
  });

  test('names can be reused with other dates, never the same dates; one default per client', async () => {
    const c = client(1);
    await fund(c, { is_default: true });
    await rejects(fund(c, { name: ' core ' }), /fund_exists/);
    const second = await fund(c, { starts_on: '2027-04-01', expires_on: '2027-04-30', is_default: true });
    assert.deepEqual((await summary(c)).filter((f) => f.is_default).map((f) => f.id), [second]);
    await rejects(fund(c, { name: 'x', expires_on: '2027-02-01' }), /expiry date/);
    await rejects(fund(c, { name: '' }), /name/);
  });

  test('booking uses the default fund, spends it, and moving past expiry releases it', async () => {
    const c = client(2);
    const f = await fund(c, { is_default: true });
    const [a] = await book([c], '2027-03-02');
    assert.equal((await billing(a, c)).fund_id, f);
    assert.equal(await balance(c), 420);
    const half = await office('split_shift', a, '2027-03-01T23:00:00Z'); // 10:00 in Sydney
    assert.equal((await billing(half, c)).fund_id, f);
    assert.equal(await balance(c), 420);
    await office('reschedule_shift', half, '10:00', '12:00', 'this', '2027-04-02');
    assert.equal((await billing(half, c)).fund_id, null);
    assert.equal(await balance(c), 540);
    await office('cancel_shifts', [a], 'x', false, 'provider');
    assert.equal(await balance(c), 600);
  });

  test('forecast matches what booking really does, and stops at the balance and the expiry', async () => {
    const c = client(3);
    const f = await fund(c, { amount: 600 });
    const dates = ['2027-03-29', '2027-03-30', '2027-03-31', '2027-04-01', '2027-04-02'];
    const blocks = [{ start_time: '09:00', end_time: '12:00' }];
    const fc = await office('fund_forecast', { client_id: c, fund_id: f, dates, blocks, support_family: 'community' });
    assert.deepEqual([fc.count, fc.hours, fc.cost, fc.balance, fc.after, fc.after_expiry, fc.short, fc.runs_out_on], [5, 15, 900, 600, -300, 2, 0, null]);
    const many = ['2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05'];
    const run = await office('fund_forecast', { client_id: c, fund_id: f, dates: many, blocks, support_family: 'community' });
    assert.deepEqual([run.short, run.runs_out_on], [2, '2027-03-04']);
    const r = await office('create_shifts_funded', input([c], '2027-03-01', daily(5)), { [c]: f });
    assert.equal(r.unfunded, 2);
    assert.equal(await balance(c), 60);
    const funded = await q(`select s.date::text d from public.shift_billing b join public.shifts s on s.id = b.shift_id where b.fund_id = $1 order by 1`, [f]);
    assert.deepEqual(funded.map((x) => x.d), many.slice(0, 3));
    // editing a shift does not count it twice
    const again = await office('fund_forecast', { client_id: c, fund_id: f, dates: ['2027-03-01'], blocks, support_family: 'community', ignore_shift: r.shift_ids[0], extra: 10 });
    assert.deepEqual([again.balance, again.cost, again.after, again.short], [240, 190, 50, 0]);
    const unpriced = await office('fund_forecast', { client_id: c, fund_id: f, dates: ['2027-03-01'], blocks: [{ start_time: '22:00', end_time: '06:00', is_sleepover: true }] });
    assert.equal(unpriced.unpriced, 1);
  });

  test('booking can choose no fund even when there is a default', async () => {
    const c = client(4);
    await fund(c, { is_default: true });
    const r = await office('create_shifts_funded', input([c], '2027-03-02'), { [c]: null });
    assert.equal((await billing(r.shift_ids[0], c)).fund_id, null);
    const list = await as(db, OFFICE, async () => (await db.query(`select * from public.unfunded_shifts('2027-03-01','2027-03-31',$1)`, [c])).rows);
    assert.deepEqual(list.map((x) => [x.shift_id, Number(x.cost), x.has_funds, x.suggested_name]), [[r.shift_ids[0], 180, true, 'Core']]);
    assert.equal((await as(db, WORKER, () => db.query(`select * from public.unfunded_shifts('2027-03-01','2027-03-31')`))).rows.length, 0);
  });

  test('split funding: only released money can be spent, unspent money rolls forward', async () => {
    const c = client(5);
    const periods = [{ starts_on: '2027-03-01', ends_on: '2027-03-15', amount: 200 }, { starts_on: '2027-03-16', ends_on: '2027-03-31', amount: 400 }];
    await rejects(fund(c, { periods: [periods[0]] }), /must end on the day/);
    await rejects(fund(c, { periods: [periods[0], { ...periods[1], starts_on: '2027-03-17' }] }), /no gaps/);
    await rejects(fund(c, { periods: [periods[0], { ...periods[1], amount: 300 }] }), /add up/);
    const f = await fund(c, { periods });
    // $180 fits the first period; the second shift does not, though the fund as a whole has the money
    const first = await book([c], '2027-03-01', daily(2));
    assert.deepEqual(await office('assign_fund', first, c, f), { assigned: 1, outside: 0, short: 1 });
    // $20 rolls over: 420 released from the 16th covers two more, not three
    const later = await book([c], '2027-03-16', daily(3));
    assert.deepEqual(await office('assign_fund', later, c, f), { assigned: 2, outside: 0, short: 1 });
    assert.equal(await balance(c), 60);
    // back-dating against money already promised to later shifts is refused, unless forced
    assert.equal((await office('assign_fund', [first[1]], c, f)).short, 1);
    assert.equal((await office('assign_fund', [first[1]], c, f, true)).assigned, 1);
    assert.equal((await summary(c))[0].runs_out_on.toISOString().slice(0, 10), '2027-03-02');
  });

  test('the split breakdown adds up to the balance', async () => {
    const c = client(6);
    const day = async (n) => (await one(`select ((now() at time zone 'Australia/Sydney')::date + ${n})::text d`)).d;
    const [a, b, x, y, z, w] = await Promise.all([-20, -11, -10, 10, 11, 30].map(day));
    const f = await fund(c, { starts_on: a, expires_on: w, amount: 3000, periods: [{ starts_on: a, ends_on: b, amount: 1000 }, { starts_on: x, ends_on: y, amount: 1000 }, { starts_on: z, ends_on: w, amount: 1000 }] });
    for (const n of [-15, 0, 15]) await office('assign_fund', await book([c], await day(n), { support_family: undefined, blocks: [{ start_time: '09:00', end_time: '10:00', item_number: 'ALT' }] }), c, f);
    const s = (await summary(c))[0];
    assert.deepEqual([s.split.carried, s.split.current, s.split.future], [950, 950, 950]);
    assert.equal(s.split.carried + s.split.current + s.split.future, Number(s.balance));
    assert.equal(Number(s.last_28), 100);
  });

  test('shrinking a fund warns before leaving bookings unfunded; deleting it keeps the shifts', async () => {
    const c = client(7);
    const f = await fund(c, { is_default: true });
    const [s] = await book([c], '2027-03-20');
    await rejects(fund(c, { id: f, expires_on: '2027-03-10' }), /fund_dates: 1 booking is outside/);
    await fund(c, { id: f, expires_on: '2027-03-10', release: true, is_default: true });
    assert.equal((await billing(s, c)).fund_id, null);
    await rejects(office('set_shift_billing', s, c, { fund_id: f }), /fund_expired: 20 Mar 2027 is after the fund expires \(10 Mar 2027\)/);
    const [d] = await book([c], '2027-03-10'); // the expiry day itself is fine
    assert.equal((await billing(d, c)).fund_id, f);
    await as(db, OFFICE, () => db.query(`delete from public.client_funds where id = $1`, [f]));
    assert.equal((await billing(d, c)).fund_id, null);
    await rejects(office('set_shift_billing', d, c, { fund_id: (await summary(client(6)))[0].id }), /does not belong/);
  });
});

describe('billing report and invoices', () => {
  const A = client(8), B = client(9);
  let shift, f;

  test('one client on a group shift can have their own times, price, travel and expenses', async () => {
    f = await fund(A, { amount: 1000 });
    [shift] = await book([A, B], '2027-03-08', { ratio: '1:2' });
    await office('set_shift_billing', shift, A, {
      item_number: 'ALT', start: '09:30', end: '11:30', fund_id: f, comment: 'Left early', travel: { km: 50, item: 'KM' },
      transport: { km: 10, item: 'KM', rate: 0.8 }, travel_minutes: 30, expense: { amount: 12.5, note: 'Parking' },
    });
    const row = (await report(A)).find((r) => r.shift_id === shift);
    assert.deepEqual(row.lines, [{ item: 'ALT', name: 'Alternative', units: 2, rate: 50 }]);
    assert.deepEqual(Object.fromEntries(row.charges.map((c) => [c.kind, c.amount])), { travel_km: 50, transport_km: 8, travel_time: 25, expense: 12.5 });
    assert.deepEqual([row.hours, row.total, row.fund_balance, row.clients, row.comment], [2, 195.5, 804.5, 2, 'Left early']);
    assert.equal((await report(B)).find((r) => r.shift_id === shift).total, 180); // the other client is untouched
    await rejects(office('set_shift_billing', shift, A, { start: '08:00', end: '11:00' }), /inside the shift \(09:00 to 12:00\)/);
    await rejects(office('set_shift_billing', shift, A, { travel: { km: 5, item: null } }), /choose a price guide item/);
    await office('set_shift_billing', shift, A, { transport: { km: 0 }, travel_minutes: 0, expense: { amount: null } });
    assert.equal((await report(A))[0].total, 150);
    await office('set_shift_billing', shift, A, { start: '09:00', end: '13:00', update_shift: true });
    assert.equal((await report(B)).find((r) => r.shift_id === shift).hours, 4);
    assert.equal((await report(A))[0].lines[0].units, 4);
  });

  test('absent clients can be billed or not; overlaps are listed on both shifts', async () => {
    const [a] = await book([A], '2027-03-09');
    const [b] = await book([A], '2027-03-09', { blocks: [{ start_time: '11:00', end_time: '14:00' }] });
    await office('set_shift_billing', a, A, { attendance: 'absent' });
    let rows = await report(A, '2027-03-09', '2027-03-09');
    assert.deepEqual(rows.map((r) => [r.hours, r.total, r.overlaps.map((o) => o.shift_id)]), [[0, 0, [b]], [3, 180, [a]]]);
    assert.equal(rows[0].pricing_warning, null);
    await office('set_shift_billing', a, A, { attendance: 'absent_billed' });
    rows = await report(A, '2027-03-09', '2027-03-09');
    assert.equal(rows[0].total, 180);
  });

  test('an approved shift locks its price but not its fund or comment', async () => {
    await approve(shift);
    await rejects(office('set_shift_billing', shift, A, { item_number: null }), /shift_locked/);
    await office('set_shift_billing', shift, A, { fund_id: null, comment: 'Checked' });
    await office('set_shift_billing', shift, A, { fund_id: f });
    assert.equal((await billing(shift, A)).comment, 'Checked');
  });

  test('recurring billing and tasks draw on the fund and invoice when due or done', async () => {
    const item = (o) => office('save_billing_item', { client_id: B, kind: 'fixed', description: 'Weekly SIL', unit_price: 100, due_on: '2027-03-03', ...o });
    const g = (await summary(B))[0].id;
    const start = await balance(B);
    await rejects(item({ frequency: 'weekly' }), /when the billing ends/);
    assert.equal(await item({ frequency: 'weekly', ends_on: '2027-04-07', fund_id: g }), 6);
    assert.equal(await balance(B), start - 500); // 7 April is after the fund ends, so it is not funded
    const rows = await q(`select id, due_on::text d, fund_id from public.client_billing_items where client_id = $1 order by due_on`, [B]);
    assert.equal(rows[5].fund_id, null);
    assert.equal(await item({ id: rows[3].id, scope: 'following', due_on: rows[3].d, unit_price: 120, fund_id: g }), 3);
    assert.equal(await balance(B), start - 540);
    await item({ id: rows[0].id, due_on: rows[0].d, status: 'skipped', fund_id: g });
    assert.equal(await balance(B), start - 440);
    assert.equal(await item({ kind: 'task', description: 'Report writing', quantity: 2, unit_price: 90, due_on: '2027-03-04' }), 1);

    const [inv] = await office('generate_invoices', '2027-03-01', '2027-03-12', [B]);
    const lines = async (id) => (await q(`select description, amount from public.invoice_lines where invoice_id = $1 order by description`, [id])).map((l) => [l.description, Number(l.amount)]);
    assert.deepEqual((await lines(inv)).map((l) => l[1]), [240, 100]); // the approved group shift and one SIL week; not the skipped week or the open task
    await rejects(item({ id: rows[1].id, due_on: rows[1].d }), /invoiced/);
    await office('void_invoice', inv, 'test');
    assert.equal(await office('remove_billing_item', rows[3].id, 'following'), 3);
    assert.equal(await item({ frequency: 'monthly', due_on: '2027-01-31', ends_on: '2027-04-30', description: 'Monthly' }), 4);
    assert.deepEqual((await q(`select due_on::text d from public.client_billing_items where description = 'Monthly' order by 1`)).map((r) => r.d), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  test('invoicing only the picked shifts; the invoice equals the report', async () => {
    const [other] = await book([A], '2027-03-10');
    await approve(other);
    const before = (await report(A)).find((r) => r.shift_id === shift);
    const [inv] = await office('generate_invoices', null, null, [A], [shift]);
    const i = await one(`select *, period_start::text ps from public.invoices where id = $1`, [inv]);
    assert.deepEqual([Number(i.total), i.client_id, i.ps], [before.total, A, '2027-03-08']);
    const rows = await report(A);
    assert.equal(rows.find((r) => r.shift_id === shift).invoice, i.number);
    assert.equal(rows.find((r) => r.shift_id === other).invoice, null);
    await rejects(office('unapprove_shift', shift), /shift_invoiced/);
    assert.deepEqual(await office('generate_invoices', null, null, [A], [shift]), []);
    await rejects(office('generate_invoices', null, null, [A], []), /nothing was selected/);
    await rejects(rpc(WORKER, 'generate_invoices', ['2027-03-01', '2027-03-31']), /forbidden/);
  });

  test('client list flags an overspent fund, and plan budgets count travel', async () => {
    const c = client(1);
    const today = (await one(`select (now() at time zone 'Australia/Sydney')::date::text d`)).d;
    await office('save_fund', { client_id: c, name: 'Tiny', starts_on: today, expires_on: '2099-01-01', amount: 10, is_default: true });
    const [s] = await book([c], today, { blocks: [{ start_time: '09:00', end_time: '10:00', item_number: 'ALT' }] });
    const flag = await as(db, OFFICE, async () => (await db.query(`select fund_issue from public.client_attention() where client_id = $1`, [c])).rows[0]);
    assert.equal(flag.fund_issue, 'Tiny is overspent');
    const plan = (await one(`insert into public.participant_plans (client_id, start_date, end_date) values ($1, $2::date - 5, $2::date + 5) returning id`, [c, today])).id;
    await db.query(`insert into public.plan_budgets (plan_id, category_no, allocated) values ($1, 2, 100)`, [plan]);
    await office('set_shift_billing', s, c, { travel: { km: 40, item: 'KM' } });
    assert.equal(Number((await one(`select committed from public.budget_summary where plan_id = $1`, [plan])).committed), 40);
  });
});
