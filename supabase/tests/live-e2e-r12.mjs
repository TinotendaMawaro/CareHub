// Live end-to-end check for rounds 10-12 against the real project: split billing, teams, adverts
// (send, reply, fill), shift types, client types / job titles, and what the staff app reads.
// Creates temporary accounts and data, and deletes all of it at the end.
//   node supabase/tests/live-e2e-r12.mjs
import { createClient } from '@supabase/supabase-js';
import { config } from 'dotenv';
config({ path: '.env.local' });

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY, opts);
let failed = 0;
const check = (cond, m, extra) => { if (cond) console.log('  ok  ', m); else { failed++; console.log('  FAIL', m, extra ?? ''); } };
const tag = `e2e${Date.now()}`;
const PASS = `E2e-${Math.random().toString(36).slice(2)}-9x!`;
const made = { users: [], clients: [], teams: [] };
let orgBefore = null;

async function person(role, first) {
  const email = `${tag}-${first.toLowerCase()}@carehub-test.invalid`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: PASS, email_confirm: true });
  if (error) throw new Error(`createUser: ${error.message}`);
  made.users.push(data.user.id);
  const p = await admin.from('profiles').insert({ id: data.user.id, email, first_name: first, last_name: 'E2E', role });
  if (p.error) throw new Error(`profile: ${p.error.message}`);
  let cg = null;
  if (role === 'caregiver') {
    const c = await admin.from('caregivers').insert({ user_id: data.user.id, name: `${first} E2E`, email, worker_level: 'level_2' }).select('id').single();
    if (c.error) throw new Error(`caregiver: ${c.error.message}`);
    cg = c.data.id;
  }
  const client = createClient(URL_, KEY, opts);
  const si = await client.auth.signInWithPassword({ email, password: PASS });
  if (si.error) throw new Error(`sign in ${first}: ${si.error.message}`);
  return { id: data.user.id, cg, db: client };
}

try {
  const o = await admin.from('organisation').select('advert_auto_assign').limit(1).single();
  orgBefore = o.data;
  check(!o.error, 'round 12 columns exist on the live database', o.error?.message);
  await admin.from('organisation').update({ advert_auto_assign: false }).neq('advert_auto_assign', null);

  const office = await person('office', 'Olive');
  const w1 = await person('caregiver', 'Wanda');
  const w2 = await person('caregiver', 'Wes');

  // temporary price guide entries
  await admin.from('support_families').upsert([
    { family_key: `${tag}_a`, label: 'E2E community', default_worker_level: 'level_2' },
    { family_key: `${tag}_b`, label: 'E2E therapy', default_worker_level: 'level_2' },
  ]);
  const items = await admin.from('support_items').upsert([
    { item_number: `${tag}-A`, name: 'E2E community hourly', family_key: `${tag}_a`, time_band: 'any', ratio: '1:1', unit: 'Hour', price_national: 50 },
    { item_number: `${tag}-B`, name: 'E2E therapy hourly', family_key: `${tag}_b`, time_band: 'any', ratio: '1:1', unit: 'Hour', price_national: 120 },
  ]);
  check(!items.error, 'temporary price guide items', items.error?.message);

  const cl = await office.db.from('clients').insert({ first_name: 'Eddie', last_name: tag, address: '1 Test St', state: 'NSW', lat: -33.8688, lng: 151.2093 }).select('id').single();
  check(!cl.error, 'office created a client', cl.error?.message);
  made.clients.push(cl.data.id);

  // --- shift, 9-12 next week, nobody on it yet
  const day = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const cr = await office.db.rpc('create_shifts', { p: { client_ids: [cl.data.id], worker_ids: [], date: day, support_family: `${tag}_a`, blocks: [{ start_time: '09:00', end_time: '12:00' }] } });
  check(!cr.error && cr.data?.shift_ids?.length === 1, 'office created an unstaffed shift', cr.error?.message);
  const shiftId = cr.data.shift_ids[0];
  const sh = await office.db.from('shifts').select('start_time,end_time').eq('id', shiftId).single();
  const t0 = new Date(sh.data.start_time).getTime();
  const at = (mins) => new Date(t0 + mins * 60_000).toISOString();

  // --- split billing: 9-10:30 community, 10:30-12 therapy item
  const sp = await office.db.rpc('set_client_splits', { p_shift: shiftId, p_client: cl.data.id, p_splits: [
    { start_time: at(0), end_time: at(90), support_family: `${tag}_a`, label: 'Shopping' },
    { start_time: at(90), end_time: at(180), item_number: `${tag}-B`, label: 'Therapy' },
  ] });
  check(!sp.error && sp.data === 2, 'split the shift into two billed parts', sp.error?.message);
  const segs = await office.db.from('shift_segments').select('item_number,units,bill_amount').eq('shift_id', shiftId).order('seg_start');
  const lines = (segs.data ?? []).map((s) => `${s.item_number}:${Number(s.units)}h:$${Number(s.bill_amount)}`);
  check(JSON.stringify(lines) === JSON.stringify([`${tag}-A:1.5h:$75`, `${tag}-B:1.5h:$180`]), `billed per part (${lines.join(', ')})`);
  const overlap = await office.db.rpc('set_client_splits', { p_shift: shiftId, p_client: cl.data.id, p_splits: [
    { start_time: at(0), end_time: at(100), support_family: `${tag}_a` }, { start_time: at(90), end_time: at(180), support_family: `${tag}_b` }] });
  check(/overlap/.test(overlap.error?.message ?? ''), 'overlapping parts are refused');
  const peek = await w1.db.from('shift_splits').select('id').eq('shift_id', shiftId);
  check((peek.data ?? []).length === 0, 'a worker not on the shift cannot see its parts');

  // --- team and advert
  const team = await office.db.from('staff_teams').insert({ name: `E2E team ${tag}` }).select('id').single();
  check(!team.error, 'office created a team', team.error?.message);
  made.teams.push(team.data.id);
  const mem = await office.db.from('staff_team_members').insert([{ team_id: team.data.id, caregiver_id: w1.cg }, { team_id: team.data.id, caregiver_id: w2.cg }]);
  check(!mem.error, 'added two staff to the team', mem.error?.message);
  const notOffice = await w1.db.from('staff_teams').insert({ name: `nope ${tag}` });
  check(!!notOffice.error, 'a worker cannot create teams');

  const ad = await office.db.rpc('advertise_shift', { p_shift: shiftId, p_staff: [], p_teams: [team.data.id], p_message: `E2E: can you take ${day} 9-12?` });
  check(!ad.error && ad.data?.sent === 2, `advertised to the team (${JSON.stringify(ad.data ?? ad.error?.message)})`);
  const n1 = await w1.db.from('notifications').select('title,type').eq('type', 'advert');
  check((n1.data ?? []).some((n) => n.title === 'Shift available'), 'worker got the advert notification');
  const mine = await w1.db.rpc('my_adverts');
  const card = (mine.data ?? []).find((a) => a.shift_id === shiftId);
  check(card && card.clients === 'Eddie' && card.state === 'offered', 'worker app lists the advert with the client first name');

  const yes = await w1.db.rpc('answer_advert', { p_shift: shiftId, p_yes: true, p_reply: 'Happy to help' });
  check(!yes.error && yes.data === 'interested', 'worker 1 says yes', yes.error?.message);
  const no = await w2.db.rpc('answer_advert', { p_shift: shiftId, p_yes: false, p_reply: null });
  check(!no.error && no.data === 'declined', 'worker 2 says no', no.error?.message);
  const replies = await office.db.from('notifications').select('title,message').eq('type', 'advert_reply').eq('user_id', office.id);
  check((replies.data ?? []).length === 1 && /Happy to help/.test(replies.data[0].message), 'the sender got one reply (a bare no is silent)');
  const offers = await office.db.from('shift_offers').select('state,reply,caregivers(name)').eq('shift_id', shiftId).not('caregiver_id', 'is', null);
  check((offers.data ?? []).length === 2, 'office sees both replies on the shift');

  const add = await office.db.rpc('add_shift_worker', { p_shift: shiftId, p_caregiver: w1.cg, p_scope: 'this' });
  check(!add.error, 'office put worker 1 on the shift', add.error?.message);
  const after = await office.db.from('shift_offers').select('state,caregiver_id').eq('shift_id', shiftId).not('caregiver_id', 'is', null);
  const st = Object.fromEntries((after.data ?? []).map((r) => [r.caregiver_id, r.state]));
  check(st[w1.cg] === 'accepted' && st[w2.cg] === 'filled', `offers closed: ${JSON.stringify(Object.values(st))}`);
  const gone = await w2.db.rpc('my_adverts');
  check(!(gone.data ?? []).some((a) => a.shift_id === shiftId), 'the filled shift left worker 2\'s list');
  const parts = await w1.db.from('shift_splits').select('label').eq('shift_id', shiftId).order('start_time');
  check(JSON.stringify((parts.data ?? []).map((p) => p.label)) === '["Shopping","Therapy"]', 'worker on the shift can read the parts (staff app card)');

  // --- shift types and categories
  const sl = await office.db.from('shift_types').select('id,is_system,sleepover').eq('is_system', true).eq('active', true);
  check((sl.data ?? []).some((t) => t.sleepover), 'built-in Sleepover type exists');
  if (sl.data?.[0]) {
    const arch = await office.db.from('shift_types').update({ active: false }).eq('id', sl.data[0].id);
    check(/cannot be archived/.test(arch.error?.message ?? ''), 'built-in type cannot be archived');
  }
  const ct = await office.db.from('clients').update({ client_type: 'E2E type' }).eq('id', cl.data.id).select('client_type').single();
  check(ct.data?.client_type === 'E2E type', 'office set a client type', ct.error?.message);
  const jt = await office.db.from('caregivers').update({ job_title: 'E2E title' }).eq('id', w2.cg).select('job_title').single();
  check(jt.data?.job_title === 'E2E title', 'office set a job title', jt.error?.message);

  // --- email queue picks up notices when they are turned on
  const q = await admin.from('email_outbox').select('category,status').in('user_id', made.users);
  console.log(`  info  ${q.data?.length ?? 0} email(s) queued for the test users (depends on Settings > Email notices)`);
} catch (e) {
  failed++;
  console.log('  FAIL unexpected:', e.message ?? e);
} finally {
  // --- clean up everything this run created
  if (orgBefore) await admin.from('organisation').update({ advert_auto_assign: orgBefore.advert_auto_assign }).neq('advert_auto_assign', null);
  await admin.from('shifts').delete().in('client_id', made.clients);
  await admin.from('clients').delete().in('id', made.clients);
  await admin.from('staff_teams').delete().in('id', made.teams);
  await admin.from('support_items').delete().like('item_number', `${tag}-%`);
  await admin.from('support_families').delete().like('family_key', `${tag}_%`);
  for (const id of made.users) {
    await admin.from('email_outbox').delete().eq('user_id', id);
    await admin.from('notifications').delete().eq('user_id', id);
    await admin.from('legal_acceptances').delete().eq('profile_id', id);
    await admin.from('caregivers').delete().eq('user_id', id);
    await admin.from('profiles').delete().eq('id', id);
    await admin.auth.admin.deleteUser(id);
  }
  const left = await Promise.all([
    admin.from('clients').select('id', { count: 'exact', head: true }).eq('last_name', tag),
    admin.from('profiles').select('id', { count: 'exact', head: true }).like('email', `${tag}-%`),
    admin.from('support_items').select('item_number', { count: 'exact', head: true }).like('item_number', `${tag}-%`),
    admin.from('staff_teams').select('id', { count: 'exact', head: true }).like('name', `%${tag}%`),
  ]);
  const remaining = left.reduce((a, r) => a + (r.count ?? 0), 0);
  console.log(remaining === 0 ? '  ok   all test data removed' : `  WARN ${remaining} test row(s) remain`);
  console.log(failed ? `${failed} check(s) FAILED` : 'LIVE CHECK PASSED');
  process.exit(failed ? 1 : 0);
}
