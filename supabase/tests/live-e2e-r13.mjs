// Live end-to-end check for round 13 against the real project: drafts and publishing, copy roster,
// and the site display (kiosk). Creates temporary accounts, a site, a client and shifts, and deletes
// all of it at the end. It never changes organisation settings and never notifies real office users
// (no hand-backs, no incident notes: those alert every office user, so the DB tests cover them).
//   node supabase/tests/live-e2e-r13.mjs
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
const made = { users: [], clients: [], sites: [] };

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
const ymd = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

try {
  const col = await admin.from('shifts').select('published, allow_handback').limit(1);
  check(!col.error, 'round 13 columns exist on the live database', col.error?.message);

  const site = await admin.from('sites').insert({ name: `E2E House ${tag}`, kind: 'sil_home', address: '1 Test St' }).select('id').single();
  if (site.error) throw new Error(`site: ${site.error.message}`);
  made.sites.push(site.data.id);

  const office = await person('office', 'Olive');
  const w1 = await person('caregiver', 'Wanda');
  const kiosk = await person('kiosk', 'Display');

  const cl = await office.db.from('clients').insert({ first_name: 'Eddie', last_name: tag, address: '1 Test St', state: 'NSW' }).select('id').single();
  check(!cl.error, 'office created a client', cl.error?.message);
  made.clients.push(cl.data.id);

  // a Monday a few weeks out, so the copy target is clear of anything real
  const base = new Date(Date.now() + 21 * 86_400_000);
  const monday = ymd(21 - ((base.getUTCDay() + 6) % 7));
  const cr = await office.db.rpc('create_shifts', { p: { client_ids: [cl.data.id], worker_ids: [w1.cg], site_id: site.data.id, date: monday, blocks: [{ start_time: '09:00', end_time: '11:00' }] } });
  check(!cr.error, 'office created a shift with Wanda on it', cr.error?.message);
  const shiftId = cr.data.shift_ids[0];

  // --- back to draft and publish again
  const sees = async () => ((await w1.db.from('shifts').select('id').eq('id', shiftId)).data ?? []).length === 1;
  check(await sees(), 'Wanda sees the published shift');
  const un = await office.db.rpc('unpublish_roster', { p_ids: [shiftId] });
  check(!un.error && un.data?.unpublished === 1 && un.data?.staff === 1, 'office took it back to draft; Wanda was told', un.error?.message ?? JSON.stringify(un.data));
  check(!(await sees()), 'Wanda can no longer see the draft');
  const nw = await w1.db.rpc('publish_roster', { p_ids: [shiftId] });
  check(!!nw.error, 'a worker cannot publish');
  const pub = await office.db.rpc('publish_roster', { p_ids: [shiftId] });
  check(!pub.error && pub.data?.published === 1, 'office published it again', pub.error?.message);
  check(await sees(), 'Wanda sees it again');
  const msg = await admin.from('notifications').select('title').eq('user_id', w1.id).order('timestamp', { ascending: false }).limit(1).single();
  check(msg.data?.title === 'New shift', 'Wanda got one "New shift" message', msg.data?.title);

  // --- copy the week forward: preview, then copy
  const sunday = ymd(21 - ((base.getUTCDay() + 6) % 7) + 6);
  const next = ymd(21 - ((base.getUTCDay() + 6) % 7) + 7);
  const args = { p_from: monday, p_to: sunday, p_target: next, p_keep_staff: true, p_clients: [cl.data.id], p_staff: null };
  const dry = await office.db.rpc('copy_roster', { ...args, p_dry_run: true });
  check(!dry.error && dry.data?.created === 1 && dry.data?.duplicates === 0, 'copy preview: 1 shift', dry.error?.message ?? JSON.stringify(dry.data));
  const run = await office.db.rpc('copy_roster', { ...args, p_dry_run: false });
  check(!run.error && run.data?.shift_ids?.length === 1, 'copied the week', run.error?.message);
  const again = await office.db.rpc('copy_roster', { ...args, p_dry_run: true });
  check(again.data?.created === 0 && again.data?.duplicates === 1, 'copying again finds the duplicate', JSON.stringify(again.data));
  const copy = await office.db.from('shifts').select('site_id, shift_workers(caregiver_id)').eq('id', run.data.shift_ids[0]).single();
  check(copy.data?.site_id === site.data.id && copy.data?.shift_workers?.[0]?.caregiver_id === w1.cg, 'the copy kept the site and Wanda');

  // --- site display
  const ks = await office.db.from('kiosk_sites').insert({ profile_id: kiosk.id, site_id: site.data.id });
  check(!ks.error, 'office linked the display to the site', ks.error?.message);
  const board = await kiosk.db.rpc('kiosk_board', { p_from: monday, p_to: sunday });
  const s0 = board.data?.shifts?.[0];
  check(!board.error && board.data?.shifts?.length === 1, 'the display sees the site\'s shift', board.error?.message);
  check(s0?.clients?.[0]?.name === 'Eddie ' + tag.slice(0, 1) + '.' && s0?.staff?.[0]?.name === 'Wanda E.', 'names are shortened on the display', JSON.stringify(s0?.clients) + JSON.stringify(s0?.staff));
  const direct = await kiosk.db.from('shifts').select('id');
  check((direct.data ?? []).length === 0, 'the display cannot read shift tables directly');
  const cls = await kiosk.db.from('clients').select('id');
  check((cls.data ?? []).length === 0, 'the display cannot read client records');
  const note = await kiosk.db.rpc('kiosk_add_note', { p_shift: shiftId, p_kind: 'progress', p_author: 'Sam E2E', p_text: 'Breakfast done' });
  check(!note.error, 'a progress note from the display', note.error?.message);
  const ns = await kiosk.db.rpc('kiosk_notes', { p_shift: shiftId });
  check(ns.data?.[0]?.author === 'Sam E2E', 'the note is signed', JSON.stringify(ns.data));
  const hist = await office.db.from('activity_log').select('action, reason, meta').eq('shift_id', shiftId).eq('action', 'kiosk_note');
  check(hist.data?.[0]?.reason === 'Breakfast done', 'the office sees it in the shift history');
  const nope = await office.db.rpc('kiosk_board', { p_from: monday, p_to: sunday });
  check(!!nope.error, 'office accounts cannot use the display feed');
} catch (e) {
  failed++;
  console.log('  FAIL unexpected:', e.message ?? e);
} finally {
  const shiftIds = ((await admin.from('shifts').select('id').in('client_id', made.clients)).data ?? []).map((r) => r.id);
  if (shiftIds.length) await admin.from('activity_log').delete().in('shift_id', shiftIds);
  await admin.from('shifts').delete().in('client_id', made.clients);
  await admin.from('clients').delete().in('id', made.clients);
  for (const id of made.users) {
    await admin.from('activity_log').delete().eq('user_id', id);
    await admin.from('email_outbox').delete().eq('user_id', id);
    await admin.from('notifications').delete().eq('user_id', id);
    await admin.from('legal_acceptances').delete().eq('profile_id', id);
    await admin.from('kiosk_sites').delete().eq('profile_id', id);
    await admin.from('caregivers').delete().eq('user_id', id);
    await admin.from('profiles').delete().eq('id', id);
    await admin.auth.admin.deleteUser(id);
  }
  await admin.from('sites').delete().in('id', made.sites);
  const left = await Promise.all([
    admin.from('clients').select('id', { count: 'exact', head: true }).eq('last_name', tag),
    admin.from('profiles').select('id', { count: 'exact', head: true }).like('email', `${tag}-%`),
    admin.from('sites').select('id', { count: 'exact', head: true }).like('name', `%${tag}%`),
  ]);
  const remaining = left.reduce((a, r) => a + (r.count ?? 0), 0);
  console.log(remaining === 0 ? '  ok   all test data removed' : `  WARN ${remaining} test row(s) remain`);
  console.log(failed ? `${failed} check(s) FAILED` : 'LIVE CHECK PASSED');
  process.exit(failed ? 1 : 0);
}
