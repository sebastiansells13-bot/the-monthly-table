import { initializeApp } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js";
import {
  getFirestore, collection, doc, deleteDoc, setDoc,
  onSnapshot, query, orderBy, limit, getDocs
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";
import {
  getStorage, ref as storageRef, uploadBytes, getDownloadURL
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-storage.js";
import {
  getFunctions, httpsCallable
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-functions.js";

// Public web config -- safe to ship client-side; Firebase's access model is
// enforced by Firestore/Storage security rules, not by hiding this object.
const firebaseConfig = {
  apiKey: "AIzaSyBTF3kv2gV6GD0ODXlbcl-pKPCEBUXu9tM",
  authDomain: "the-monthly-table.firebaseapp.com",
  projectId: "the-monthly-table",
  storageBucket: "the-monthly-table.firebasestorage.app",
  messagingSenderId: "510176592929",
  appId: "1:510176592929:web:b1c7c9eb87f0f596d84f60",
  measurementId: "G-XFHNZ4FEQL"
};

const CATS = {
  'Food Distribution': 'chile',
  'Volunteer Day': 'sage',
  'Community Meal': 'gold',
  'Wellness & Care': 'turquoise',
  'Supply Drive': 'sage'
};
const CAT_LIST = Object.keys(CATS);
const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const SUBMIT_COOLDOWN_MS = 45000;
// Must match storage.rules.
const PHOTO_TYPES = ['image/jpeg','image/png','image/gif','image/webp'];
const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function pad(n){ return String(n).padStart(2,'0'); }
function todayISO(){
  const d = new Date();
  return d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate());
}
function parseISO(iso){
  const [y,m,d] = iso.split('-').map(Number);
  return new Date(y, m-1, d);
}
function escapeHtml(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function slugify(s){
  return String(s || 'event').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/(^-|-$)/g,'').slice(0,40) || 'event';
}
function getVisitorId(){
  try{
    let id = localStorage.getItem('mt_visitor_id');
    if (!id){
      id = (crypto.randomUUID ? crypto.randomUUID() : ('v-' + Math.random().toString(36).slice(2) + Date.now().toString(36)));
      localStorage.setItem('mt_visitor_id', id);
    }
    return id;
  } catch(e){
    window.__mtVisitorFallback = window.__mtVisitorFallback || ('v-' + Math.random().toString(36).slice(2));
    return window.__mtVisitorFallback;
  }
}

// ---- calendar link builders ----
function buildGoogleCalUrl(e){
  const [y,m,d] = e.date.split('-').map(Number);
  let datesParam, ctz = '';
  if (e.startTime){
    const [sh,sm] = e.startTime.split(':').map(Number);
    let eh = sh + 1, em = sm;
    if (e.endTime){ [eh,em] = e.endTime.split(':').map(Number); }
    datesParam = `${y}${pad(m)}${pad(d)}T${pad(sh)}${pad(sm)}00/${y}${pad(m)}${pad(d)}T${pad(eh)}${pad(em)}00`;
    ctz = '&ctz=America%2FDenver';
  } else {
    const end = new Date(y, m-1, d+1);
    datesParam = `${y}${pad(m)}${pad(d)}/${end.getFullYear()}${pad(end.getMonth()+1)}${pad(end.getDate())}`;
  }
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: e.title || 'Community event',
    dates: datesParam,
    details: e.description || '',
    location: e.location || ''
  });
  return `https://www.google.com/calendar/render?${params.toString()}${ctz}`;
}
function buildICS(e){
  const [y,m,d] = e.date.split('-').map(Number);
  const now = new Date();
  const dtstamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth()+1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  let startLine, endLine;
  if (e.startTime){
    const [sh,sm] = e.startTime.split(':').map(Number);
    let eh = sh + 1, em = sm;
    if (e.endTime){ [eh,em] = e.endTime.split(':').map(Number); }
    startLine = `DTSTART;TZID=America/Denver:${y}${pad(m)}${pad(d)}T${pad(sh)}${pad(sm)}00`;
    endLine = `DTEND;TZID=America/Denver:${y}${pad(m)}${pad(d)}T${pad(eh)}${pad(em)}00`;
  } else {
    const end = new Date(y, m-1, d+1);
    startLine = `DTSTART;VALUE=DATE:${y}${pad(m)}${pad(d)}`;
    endLine = `DTEND;VALUE=DATE:${end.getFullYear()}${pad(end.getMonth()+1)}${pad(end.getDate())}`;
  }
  const esc = s => String(s || '').replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\n/g,'\\n');
  return [
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//The Monthly Table//EN','CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${e.id}@themonthlytable.app`,
    `DTSTAMP:${dtstamp}`,
    startLine, endLine,
    `SUMMARY:${esc(e.title)}`,
    `DESCRIPTION:${esc(e.description + (e.time ? ' (Time: ' + e.time + ')' : ''))}`,
    `LOCATION:${esc(e.location)}`,
    'END:VEVENT','END:VCALENDAR'
  ].join('\r\n');
}
function downloadIcs(e){
  const blob = new Blob([buildICS(e)], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = slugify(e.title) + '.ics';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- chips ----
let activeFilter = 'All';
const chipsEl = document.getElementById('chips');
function renderChips(){
  const cats = ['All', ...CAT_LIST];
  chipsEl.innerHTML = cats.map(c =>
    `<button class="chip" data-cat="${escapeHtml(c)}" aria-pressed="${c===activeFilter}">${escapeHtml(c)}</button>`
  ).join('');
  chipsEl.querySelectorAll('.chip').forEach(btn => {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.cat;
      renderChips();
      renderEvents();
      // The chips were just rebuilt, so put keyboard focus back on this one.
      const again = chipsEl.querySelector('[aria-pressed="true"]');
      if (again) again.focus({ preventScroll: true });
    });
  });
}
renderChips();

let allEvents = [];
const rsvpCache = {};   // id -> { count, isIn, loaded, failed, error }
const uiState = {};     // id -> { open, error, confirmingDelete, busy }
// id -> signed manage-link token, only for events this visitor opened from
// their emailed link. Kept in memory only (and stripped from the URL), so it
// isn't left in history or a copied address bar.
const manageTokens = {};
// id -> the version of one of those events that's still waiting for approval.
// Only this host's page has it: the board itself never loads pending events.
const ownPending = {};
let pendingFocusId = null;
// The event a shared link (#event=<id>) points at: highlighted for as long as
// the page is open, scrolled to once.
let linkedEventId = null;
let linkedEventPending = false;
let firestore = null;
let storageService = null;
let functionsService = null;
let adminUnlocked = false;
let adminPassphrase = '';
let adminPending = [];

function callFn(name, data){
  if (!functionsService) return Promise.reject(new Error('functions unavailable'));
  return httpsCallable(functionsService, name)(data).then(r => r.data);
}
// Errors the Cloud Functions throw on purpose carry a message meant for the
// visitor; anything else (network, crash) gets the caller's fallback.
// (A function that isn't deployed also reports not-found, but with a bare
// status like "NOT_FOUND" as the message -- that's not for visitors.)
function friendlyError(err, fallback){
  const code = err && err.code ? String(err.code).replace(/^functions\//, '') : '';
  const msg = err && err.message ? String(err.message) : '';
  if (['invalid-argument','permission-denied','not-found','resource-exhausted','failed-precondition'].includes(code) && msg && !/^[A-Z_]+$/.test(msg)) return msg;
  return fallback;
}

const REVIEW_FIELDS = [
  ['title', 'Event name'], ['category', 'Category'], ['date', 'Date'], ['time', 'Time'],
  ['startTime', 'Start'], ['endTime', 'End'], ['location', 'Location'], ['hostName', 'Host'],
  ['hostContact', 'Contact'], ['description', 'Description'], ['volunteersNeeded', 'Volunteers']
];
function shownValue(v){ return String(v == null || v === 0 ? '' : v); }

// What a host is editing: their unapproved version if there is one.
function hostVersion(id){
  return ownPending[id] || allEvents.find(x => x.id === id);
}
function onBoard(id){ return allEvents.some(e => e.id === id); }

function vol0(e){ return Number(e.volunteersNeeded) || 0; }
// "9:00" vs "10:00" don't sort as strings, so prefer the HH:MM start time
// when a host set one and fall back to the free-text time otherwise.
function sortKey(e){ return (e.date || '') + ' ' + (e.startTime || e.time || ''); }
function labelFor(e){ return MONTHS[parseISO(e.date).getMonth()] + ' ' + parseISO(e.date).getDate(); }

function editPanelHTML(id, ui){
  const e = hostVersion(id);
  if (ui.confirmingDelete){
    return `
      <div class="manage-panel">
        <span class="manage-err">${escapeHtml(ui.error || (onBoard(id) ? "Remove this listing for everyone? This can't be undone." : "Withdraw this event? This can't be undone."))}</span>
        <div class="manage-actions">
          <button type="button" class="btn danger" data-action="confirm-cancel" data-id="${id}" ${ui.busy ? 'disabled' : ''}>${ui.busy ? 'Removing…' : 'Yes, remove it'}</button>
          <button type="button" class="btn subtle" data-action="deny-cancel" data-id="${id}">No, keep it</button>
        </div>
      </div>`;
  }
  const catOptions = CAT_LIST.map(c => `<option value="${escapeHtml(c)}" ${c===e.category?'selected':''}>${escapeHtml(c)}</option>`).join('');
  return `
    <div class="manage-panel">
      <div class="field"><label for="edit-title-${id}">Event name</label><input type="text" id="edit-title-${id}" value="${escapeHtml(e.title)}" maxlength="80"></div>
      <div class="row">
        <div class="field"><label for="edit-category-${id}">Category</label><select id="edit-category-${id}">${catOptions}</select></div>
        <div class="field"><label for="edit-date-${id}">Date</label><input type="date" id="edit-date-${id}" value="${escapeHtml(e.date)}"></div>
      </div>
      <div class="field"><label for="edit-time-${id}">Time</label><input type="text" id="edit-time-${id}" value="${escapeHtml(e.time)}" maxlength="40"></div>
      <div class="row">
        <div class="field"><label for="edit-start-${id}">Start (optional)</label><input type="time" id="edit-start-${id}" value="${escapeHtml(e.startTime||'')}"></div>
        <div class="field"><label for="edit-end-${id}">End (optional)</label><input type="time" id="edit-end-${id}" value="${escapeHtml(e.endTime||'')}"></div>
      </div>
      <div class="field"><label for="edit-location-${id}">Location</label><input type="text" id="edit-location-${id}" value="${escapeHtml(e.location)}" maxlength="100"></div>
      <div class="row">
        <div class="field"><label for="edit-host-${id}">Your name</label><input type="text" id="edit-host-${id}" value="${escapeHtml(e.hostName)}" maxlength="60"></div>
        <div class="field"><label for="edit-contact-${id}">Contact</label><input type="text" id="edit-contact-${id}" value="${escapeHtml(e.hostContact||'')}" maxlength="80"></div>
      </div>
      <div class="field"><label for="edit-desc-${id}">Description</label><textarea id="edit-desc-${id}" maxlength="400">${escapeHtml(e.description)}</textarea></div>
      <div class="field"><label for="edit-vol-${id}">Volunteers needed</label><input type="number" id="edit-vol-${id}" min="0" max="200" value="${vol0(e)}"></div>
      ${ui.error ? `<span class="manage-err">${escapeHtml(ui.error)}</span>` : ''}
      <div class="manage-actions">
        <button type="button" class="btn" data-action="save-edit" data-id="${id}" ${ui.busy ? 'disabled' : ''}>${ui.busy ? 'Saving…' : 'Save changes'}</button>
        <button type="button" class="btn danger" data-action="cancel-event" data-id="${id}">Cancel this event</button>
        <button type="button" class="btn subtle" data-action="manage-toggle" data-id="${id}">Close</button>
      </div>
    </div>`;
}

function cardHTML(e){
  const dt = parseISO(e.date);
  const badgeClass = CATS[e.category] || 'sage';
  const vol = vol0(e);
  const rc = rsvpCache[e.id] || { count: 0, isIn: false, loaded: false };
  const ui = uiState[e.id] || {};
  const googleUrl = buildGoogleCalUrl(e);
  const photoBlock = e.photoUrl ? `<img class="card-photo" src="${escapeHtml(e.photoUrl)}" alt="Photo or flyer for ${escapeHtml(e.title)}" loading="lazy">` : '';

  const editBtn = manageTokens[e.id] ? `<button type="button" class="manage-btn" data-action="manage-toggle" data-id="${e.id}" aria-expanded="${!!ui.open}">Edit</button>` : '';
  const waiting = ownPending[e.id] ? `<p class="waiting-note">${e.pending ? 'Waiting for approval. Only you can see this.' : 'Your changes are waiting for approval. Neighbors still see the version below.'}</p>` : '';

  const actionRow = e.pending ? `<div class="action-row">${editBtn}</div>` : `
    <div class="action-row">
      <button type="button" class="rsvp-btn ${rc.isIn ? 'in' : ''}" data-action="rsvp" data-id="${e.id}" aria-pressed="${rc.isIn}" aria-describedby="rsvp-count-${escapeHtml(e.id)}">${rc.isIn ? '✓ You\u2019re in' : '🙋 I\u2019m in'}</button>
      <span class="rsvp-count" id="rsvp-count-${escapeHtml(e.id)}">${rc.error ? escapeHtml(rc.error) : rc.failed ? '' : (rc.loaded ? rc.count : '…') + ' going'}</span>
      <div class="cal-links">
        <a href="${googleUrl}" target="_blank" rel="noopener noreferrer" aria-label="Add to Google Calendar" title="Add to Google Calendar">Google</a>
        <button type="button" data-action="ics" data-id="${e.id}" aria-label="Download calendar file (.ics)" title="Download for Apple Calendar, Outlook, and others">.ics</button>
        <button type="button" data-action="share" data-id="${escapeHtml(e.id)}" aria-label="Share ${escapeHtml(e.title)}">Share</button>
      </div>
      ${editBtn}
    </div>`;

  const managePanel = ui.open && manageTokens[e.id] ? editPanelHTML(e.id, ui) : '';

  return `
    <article class="card${ui.open ? ' managing' : ''}${e.id === linkedEventId ? ' linked' : ''}" id="event-${escapeHtml(e.id)}" tabindex="-1">
      ${waiting}
      ${photoBlock}
      <div class="top-row">
        <div class="date-tab">
          <span class="mon">${MONTHS[dt.getMonth()]}</span>
          <span class="day">${dt.getDate()}</span>
        </div>
        <div>
          <span class="badge ${badgeClass}">${escapeHtml(e.category || 'Community')}</span>
          <h3>${escapeHtml(e.title)}</h3>
        </div>
      </div>
      <div class="meta-line"><span aria-hidden="true">🕘</span><span class="visually-hidden">Time:</span><b>${escapeHtml(e.time)}</b></div>
      <div class="meta-line"><span aria-hidden="true">📍</span><span class="visually-hidden">Location:</span><b>${escapeHtml(e.location)}</b></div>
      <p class="desc">${escapeHtml(e.description)}</p>
      <div class="foot">
        <span>Hosted by ${escapeHtml(e.hostName || 'a neighbor')}</span>
        ${vol > 0 ? `<span class="vol-tag">${vol} volunteer${vol===1?'':'s'} needed</span>` : ''}
        ${e.hostContact ? `<span class="contact">Contact: ${escapeHtml(e.hostContact)}</span>` : ''}
      </div>
      ${actionRow}
      ${managePanel}
    </article>`;
}

// The grid is rebuilt from scratch on every change (live snapshot, RSVP
// counts arriving), so carry over anything a host is mid-way through typing
// in an open Manage panel, plus which field had focus.
function snapshotInputs(grid){
  const values = {};
  grid.querySelectorAll('input[id], select[id], textarea[id]').forEach(el => { values[el.id] = el.value; });
  const active = document.activeElement;
  const inGrid = active && grid.contains(active);
  const card = inGrid ? active.closest('.card') : null;
  return {
    values,
    focusId: inGrid ? active.id : null,
    // Buttons have no id of their own; find them again by what they do.
    focusAction: inGrid && active.dataset.action ? { action: active.dataset.action, id: active.dataset.id } : null,
    focusCardId: card ? card.id : null
  };
}
function restoreInputs(grid, snap){
  Object.entries(snap.values).forEach(([id, v]) => {
    const el = document.getElementById(id);
    if (el && grid.contains(el)) el.value = v;
  });
  let target = snap.focusId ? document.getElementById(snap.focusId) : null;
  if (!target && snap.focusAction){
    target = [...grid.querySelectorAll('[data-action]:not([disabled])')].find(b =>
      b.dataset.action === snap.focusAction.action && b.dataset.id === snap.focusAction.id);
  }
  // The control is gone (a panel closed, or a question replaced it): stay on the card.
  if (!target && snap.focusCardId) target = document.getElementById(snap.focusCardId);
  if (target) target.focus({ preventScroll: true });
}

function renderEvents(){
  const grid = document.getElementById('event-grid');
  const today = todayISO();
  let upcoming = allEvents
    .filter(e => e.date >= today)
    .sort((a,b) => sortKey(a).localeCompare(sortKey(b)));
  const upcomingAll = upcoming;
  // This host's own events that aren't on the board yet, so they can edit them.
  const waiting = Object.values(ownPending).filter(e => e.date >= today && !onBoard(e.id)).map(e => ({ ...e, pending: true }));
  upcoming = [...waiting, ...upcoming];
  if (activeFilter !== 'All') upcoming = upcoming.filter(e => e.category === activeFilter);

  const inputs = snapshotInputs(grid);
  if (!boardLoaded){
    // keep the "Loading…" / error placeholder until the first snapshot lands
  } else if (upcomingAll.length + waiting.length === 0){
    grid.innerHTML = `
      <div class="empty-state">
        <h3>Nothing on the board right now.</h3>
        <p>Have something in mind — a pantry, a meal, a care day? Send it in, and neighbors will see it here once it’s approved.</p>
        <div class="ctas">
          <a class="btn" href="#host">Host an event</a>
          <a class="btn ghost" href="#notify">Email me when one's posted</a>
        </div>
      </div>`;
  } else if (upcoming.length === 0){
    grid.innerHTML = `<div class="empty-state"><p>Nothing in “${escapeHtml(activeFilter)}” right now. <button type="button" class="manage-btn" data-action="show-all">Show all events</button></p></div>`;
  } else {
    // A malformed document (bad data another client wrote, or a legacy
    // record missing a field this version expects) shouldn't take the
    // whole board down -- render what we can, skip what throws.
    grid.innerHTML = upcoming.map(e => {
      try { return cardHTML(e); }
      catch(err){ console.error('card render failed, skipping', e && e.id, err); return ''; }
    }).join('');
    restoreInputs(grid, inputs);
    upcoming.forEach(e => { if (!e.pending) ensureRsvpLoaded(e.id); });
    if (pendingFocusId){
      const card = document.getElementById('event-' + pendingFocusId);
      if (card){
        pendingFocusId = null;
        // Instant, not smooth: this usually runs while the page is still
        // loading, and a smooth scroll gets cancelled by layout shifts.
        card.scrollIntoView({ behavior: 'instant', block: 'start' });
        const first = card.querySelector('input, select, textarea');
        if (first) first.focus({ preventScroll: true });
      }
    }
  }

  if (boardLoaded && linkedEventPending) showLinkedEvent();

  // Filters and "0 / 0 / —" stats only add noise on an empty board.
  if (boardLoaded){
    chipsEl.hidden = upcomingAll.length === 0;
    document.getElementById('stat-row').hidden = upcomingAll.length === 0;
  }

  // stats
  if (boardLoaded){
    const hostSet = new Set(upcomingAll.map(e => (e.hostName || '').trim().toLowerCase()).filter(Boolean));
    document.getElementById('stat-upcoming').textContent = upcomingAll.length;
    document.getElementById('stat-hosts').textContent = hostSet.size;
    const next = upcomingAll[0];
    document.getElementById('stat-next').textContent = next ? (next.date === today ? 'Today' : labelFor(next)) : '—';
  }

  if (adminUnlocked) renderAdminList();
}
let boardLoaded = false;
renderEvents();

// Every render calls this for every card, so track in-flight fetches --
// otherwise each count that arrives re-renders and re-requests all the
// others that haven't landed yet. Counts are batched into one re-render.
const rsvpPending = new Set();
let rsvpRenderQueued = false;
function ensureRsvpLoaded(id){
  if (!firestore || rsvpPending.has(id) || (rsvpCache[id] && rsvpCache[id].loaded)) return;
  rsvpPending.add(id);
  const vid = getVisitorId();
  getDocs(query(collection(firestore, 'events', id, 'rsvps'), limit(200)))
    .then(snap => {
      rsvpCache[id] = { count: snap.size, isIn: snap.docs.some(d => d.id === vid), loaded: true };
    })
    .catch(() => {
      rsvpCache[id] = { count: 0, isIn: false, loaded: true, failed: true };
    })
    .finally(() => {
      rsvpPending.delete(id);
      if (!rsvpRenderQueued){
        rsvpRenderQueued = true;
        requestAnimationFrame(() => { rsvpRenderQueued = false; renderEvents(); });
      }
    });
}

// ---- event delegation for card actions ----
document.getElementById('event-grid').addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  if (action === 'show-all'){ activeFilter = 'All'; renderChips(); return renderEvents(); }
  if (action === 'rsvp') return handleRsvp(id);
  if (action === 'ics') return handleIcs(id);
  if (action === 'share') return handleShare(id, btn);
  if (action === 'manage-toggle') return handleManageToggle(id);
  if (action === 'save-edit') return handleSaveEdit(id);
  if (action === 'cancel-event') return handleCancelPrompt(id);
  if (action === 'confirm-cancel') return handleConfirmCancel(id);
  if (action === 'deny-cancel') return handleDenyCancel(id);
});

async function handleRsvp(id){
  if (!firestore) return;
  const vid = getVisitorId();
  const rsvpDocRef = doc(firestore, 'events', id, 'rsvps', vid);
  const cur = rsvpCache[id] || { count: 0, isIn: false, loaded: true };
  try{
    if (cur.isIn){
      await deleteDoc(rsvpDocRef);
      rsvpCache[id] = { count: Math.max(0, cur.count - 1), isIn: false, loaded: true, failed: cur.failed };
    } else {
      await setDoc(rsvpDocRef, { at: Date.now() });
      rsvpCache[id] = { count: cur.count + 1, isIn: true, loaded: true, failed: cur.failed };
    }
  } catch(e){
    console.error('rsvp failed', e);
    rsvpCache[id] = { ...cur, error: 'Couldn’t save that — try again.' };
  }
  renderEvents();
}

async function handleIcs(id){
  const e = allEvents.find(x => x.id === id);
  if (!e) return;
  try{ downloadIcs(e); } catch(err){ console.error('ics download failed', err); }
}

// ---- links to one event ----
// Built from the page's own address, never from location.hash, so a host's
// private #manage link can't end up in something they share.
function eventUrl(id){
  return location.origin + location.pathname + '#event=' + encodeURIComponent(id);
}
async function handleShare(id, btn){
  const e = allEvents.find(x => x.id === id);
  if (!e) return;
  const url = eventUrl(id);
  // Phones get their own share menu; elsewhere, copying the link is more useful.
  if (navigator.share && matchMedia('(pointer: coarse)').matches){
    try{
      await navigator.share({ title: e.title, text: `${e.title} · ${labelFor(e)}, ${e.time}`, url });
      return;
    } catch(err){
      if (err && err.name === 'AbortError') return; // closed the menu
    }
  }
  try{
    await navigator.clipboard.writeText(url);
    btn.textContent = 'Link copied';
    btn.setAttribute('aria-label', 'Link copied');
    setTimeout(() => { btn.textContent = 'Share'; btn.setAttribute('aria-label', 'Share ' + e.title); }, 2500);
  } catch(err){
    window.prompt('Copy this link:', url);
  }
}
function showLinkedEvent(){
  linkedEventPending = false;
  const card = document.getElementById('event-' + linkedEventId);
  if (card){
    card.scrollIntoView({ behavior: 'instant', block: 'center' });
    card.focus({ preventScroll: true });
    return;
  }
  const known = allEvents.some(e => e.id === linkedEventId);
  showManageBanner(known
    ? 'That event has already happened. Here’s what’s coming up.'
    : 'That event isn’t on the board anymore. Here’s what’s coming up.', true);
  document.getElementById('board').scrollIntoView({ behavior: 'instant', block: 'start' });
}
function checkEventHash(){
  const m = /^#event=(.+)$/.exec(location.hash);
  if (!m) return;
  try{ linkedEventId = decodeURIComponent(m[1]); } catch(e){ return; }
  linkedEventPending = true;
  activeFilter = 'All';
  renderChips();
  renderEvents();
}

function handleManageToggle(id){
  const cur = uiState[id];
  uiState[id] = (cur && cur.open)
    ? { open: false, error: null, confirmingDelete: false }
    : { open: true, error: null };
  renderEvents();
}

async function handleSaveEdit(id){
  const e = hostVersion(id);
  if (!e || !manageTokens[id]) return;
  const g = field => { const el = document.getElementById(`edit-${field}-${id}`); return el ? el.value : ''; };
  const updated = {
    title: g('title').trim(),
    category: g('category') || e.category,
    date: g('date') || e.date,
    time: g('time').trim(),
    startTime: g('start') || '',
    endTime: g('end') || '',
    location: g('location').trim(),
    hostName: g('host').trim(),
    hostContact: g('contact').trim(),
    description: g('desc').trim(),
    volunteersNeeded: Number(g('vol')) || 0
  };
  if (!updated.title || !updated.date || !updated.time || !updated.location || !updated.hostName || !updated.description){
    uiState[id] = { ...uiState[id], error: 'Fill in the required fields.' };
    return renderEvents();
  }
  if (updated.startTime && updated.endTime && updated.endTime <= updated.startTime){
    uiState[id] = { ...uiState[id], error: 'End time needs to be after the start time.' };
    return renderEvents();
  }
  uiState[id] = { ...uiState[id], busy: true, error: null };
  renderEvents();
  try{
    await callFn('updateEvent', { token: manageTokens[id], event: updated });
    uiState[id] = { open: false, error: null };
    ownPending[id] = { ...e, ...updated, id };
    showManageBanner('Saved. Your changes will show on the board once they’re approved.');
  } catch(err){
    console.error('save failed', err);
    uiState[id] = { ...uiState[id], busy: false, error: friendlyError(err, "Couldn't save — please try again.") };
  }
  renderEvents();
}

function handleCancelPrompt(id){
  uiState[id] = { ...(uiState[id]||{}), confirmingDelete: true, error: null };
  renderEvents();
}
function handleDenyCancel(id){
  uiState[id] = { ...(uiState[id]||{}), confirmingDelete: false };
  renderEvents();
}
async function handleConfirmCancel(id){
  if (!manageTokens[id]) return;
  uiState[id] = { ...uiState[id], busy: true, error: null };
  renderEvents();
  try{
    await callFn('cancelEvent', { token: manageTokens[id] });
    delete uiState[id];
    delete manageTokens[id];
    delete ownPending[id];
    const wasLive = onBoard(id);
    allEvents = allEvents.filter(e => e.id !== id);
    showManageBanner(wasLive ? 'Your event was removed from the board.' : 'Your event was withdrawn.');
  } catch(err){
    console.error('cancel failed', err);
    uiState[id] = { ...uiState[id], busy: false, error: friendlyError(err, "Couldn't remove it — please try again.") };
  }
  renderEvents();
}

const manageBanner = document.getElementById('manage-banner');
function showManageBanner(text, isError){
  manageBanner.textContent = text;
  manageBanner.className = 'manage-banner' + (isError ? ' err' : '');
  manageBanner.hidden = false;
}

// ---- Firebase wiring ----
try{
  const app = initializeApp(firebaseConfig);
  firestore = getFirestore(app);
  try{ storageService = getStorage(app); } catch(e){ storageService = null; }
  try{ functionsService = getFunctions(app, 'us-central1'); } catch(e){ functionsService = null; }
} catch(e){
  console.error('firebase init failed', e);
}

function showBoardError(){
  const grid = document.getElementById('event-grid');
  grid.innerHTML = '<div class="empty-state">Couldn’t load the board right now — check your connection and reload the page.</div>';
  grid.setAttribute('aria-busy', 'false');
}

if (!firestore){
  document.getElementById('form-status').textContent = 'Live posting isn’t available right now.';
  document.getElementById('form-status').className = 'form-status err';
  showBoardError();
} else {
  const eventsQuery = query(collection(firestore, 'events'), orderBy('date','asc'), limit(500));
  onSnapshot(eventsQuery,
    snap => {
      allEvents = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      // Approved while the host had the page open: nothing is waiting any more.
      for (const e of allEvents){
        const mine = ownPending[e.id];
        if (mine && REVIEW_FIELDS.every(([k]) => shownValue(mine[k]) === shownValue(e[k]))) delete ownPending[e.id];
      }
      boardLoaded = true;
      document.getElementById('event-grid').setAttribute('aria-busy', 'false');
      renderEvents();
    },
    err => {
      console.error('events subscription error', err);
      if (!boardLoaded) showBoardError();
    }
  );
}

// ---- form submit ----
const form = document.getElementById('event-form');
const statusEl = document.getElementById('form-status');
// Past-dated events never show on the board, so don't let hosts pick one.
document.getElementById('f-date').min = todayISO();

// "14:00" -> { text: "2:00", ampm: "PM" }
function to12h(hhmm){
  const [h, m] = hhmm.split(':').map(Number);
  return { text: `${h % 12 || 12}:${pad(m)}`, ampm: h < 12 ? 'AM' : 'PM' };
}
function timeRangeText(start, end){
  if (!start) return '';
  const s = to12h(start);
  if (!end) return `${s.text} ${s.ampm}`;
  const e = to12h(end);
  return s.ampm === e.ampm ? `${s.text}–${e.text} ${e.ampm}` : `${s.text} ${s.ampm}–${e.text} ${e.ampm}`;
}
// Fill the board's display time from the start/end pickers, until the host
// types their own wording.
const timeInput = document.getElementById('f-time');
let timeEdited = false;
timeInput.addEventListener('input', () => { timeEdited = timeInput.value.trim() !== ''; });
['f-start','f-end'].forEach(id => document.getElementById(id).addEventListener('change', () => {
  if (timeEdited) return;
  timeInput.value = timeRangeText(document.getElementById('f-start').value, document.getElementById('f-end').value);
}));

const descInput = document.getElementById('f-desc');
const descCount = document.getElementById('f-desc-count');
function updateDescCount(){
  const n = descInput.value.length;
  descCount.textContent = `${n} / 400`;
  descCount.classList.toggle('near', n >= 360);
}
descInput.addEventListener('input', updateDescCount);
form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!firestore){
    statusEl.textContent = 'Board isn’t connected right now — try reopening the page.';
    statusEl.className = 'form-status err';
    return;
  }
  const fd = new FormData(form);

  // honeypot — bots that fill every field get a fake success, no write
  if ((fd.get('website') || '').toString().trim()){
    form.reset();
    statusEl.textContent = 'Sent! Check your email for a link to edit or cancel it.';
    statusEl.className = 'form-status ok';
    return;
  }

  // throttle repeat posting from this browser
  let lastSubmit = 0;
  try{ lastSubmit = Number(localStorage.getItem('mt_last_submit')) || 0; } catch(e){}
  const waitMs = SUBMIT_COOLDOWN_MS - (Date.now() - lastSubmit);
  if (waitMs > 0){
    statusEl.textContent = `Please wait ${Math.ceil(waitMs/1000)}s before posting again.`;
    statusEl.className = 'form-status err';
    return;
  }

  const email = (fd.get('email') || '').toString().trim();
  if (!EMAIL_RE.test(email) || email.length > 254){
    statusEl.textContent = 'Add a valid email so we can send your edit link.';
    statusEl.className = 'form-status err';
    return;
  }

  const data = {
    title: (fd.get('title') || '').toString().trim(),
    category: (fd.get('category') || '').toString(),
    date: (fd.get('date') || '').toString(),
    time: (fd.get('time') || '').toString().trim(),
    startTime: (fd.get('startTime') || '').toString(),
    endTime: (fd.get('endTime') || '').toString(),
    location: (fd.get('location') || '').toString().trim(),
    hostName: (fd.get('hostName') || '').toString().trim(),
    hostContact: (fd.get('hostContact') || '').toString().trim(),
    description: (fd.get('description') || '').toString().trim(),
    volunteersNeeded: Number(fd.get('volunteersNeeded')) || 0,
    photoAssetId: '',
    photoUrl: ''
  };
  if (!data.title || !data.category || !data.date || !data.time || !data.location || !data.hostName || !data.description){
    statusEl.textContent = 'Fill in the required fields first.';
    statusEl.className = 'form-status err';
    return;
  }
  if (data.date < todayISO()){
    statusEl.textContent = 'Pick today or a later date.';
    statusEl.className = 'form-status err';
    return;
  }
  if (data.startTime && data.endTime && data.endTime <= data.startTime){
    statusEl.textContent = 'End time needs to be after the start time.';
    statusEl.className = 'form-status err';
    return;
  }

  const photoFile = fd.get('photo');
  if (photoFile && photoFile.size > 0){
    if (!PHOTO_TYPES.includes(photoFile.type)){
      statusEl.textContent = 'Photos need to be JPG, PNG, GIF, or WebP.';
      statusEl.className = 'form-status err';
      return;
    }
    if (photoFile.size > PHOTO_MAX_BYTES){
      statusEl.textContent = 'That photo is over 8 MB — try a smaller one.';
      statusEl.className = 'form-status err';
      return;
    }
  }

  const submitBtn = document.getElementById('submit-btn');
  submitBtn.disabled = true;
  statusEl.textContent = 'Sending…';
  statusEl.className = 'form-status';
  try{
    const photo = fd.get('photo');
    let photoFailed = false;
    if (photo && photo.size > 0 && storageService){
      photoFailed = true;
      try{
        const path = 'event-photos/' + Date.now() + '-' + slugify(data.title) + '-' + photo.name.replace(/[^a-zA-Z0-9.]+/g,'-');
        const fileRef = storageRef(storageService, path);
        await uploadBytes(fileRef, photo);
        data.photoUrl = await getDownloadURL(fileRef);
        data.photoAssetId = path;
        photoFailed = false;
      } catch(err){ console.error('photo upload failed', err); }
    }

    const result = await callFn('createEvent', { event: data, email, website: '' });
    form.reset();
    try{ localStorage.setItem('mt_last_submit', String(Date.now())); } catch(e){}
    updateDescCount();
    timeEdited = false;
    const photoNote = photoFailed ? ' (The photo didn’t upload, so it was sent without one.)' : '';
    if (result && result.emailSent === false){
      statusEl.textContent = 'Sent for approval — but we couldn’t email your edit link. Use “Lost your edit link?” to try again.' + photoNote;
      statusEl.className = 'form-status err';
    } else {
      statusEl.textContent = `Sent! It’ll show on the board once it’s approved. Check ${email} for a link to edit or cancel it.` + photoNote;
      statusEl.className = 'form-status ok';
    }
  } catch(e){
    console.error('submit failed', e);
    statusEl.textContent = friendlyError(e, 'Couldn’t send that — please try again.');
    statusEl.className = 'form-status err';
  } finally{
    submitBtn.disabled = false;
  }
});

// ---- notify signup ----
const notifyForm = document.getElementById('notify-form');
const notifyStatus = document.getElementById('notify-status');
notifyForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!firestore){
    notifyStatus.textContent = 'Signups aren’t connected right now — try reloading the page.';
    notifyStatus.className = 'form-status notify-status err';
    return;
  }
  const fd = new FormData(notifyForm);

  // honeypot — bots that fill every field get a fake success, no write
  if ((fd.get('website') || '').toString().trim()){
    notifyForm.reset();
    notifyStatus.textContent = 'You’re in — watch your inbox.';
    notifyStatus.className = 'form-status notify-status ok';
    return;
  }

  const email = (fd.get('email') || '').toString().trim();
  if (!EMAIL_RE.test(email) || email.length > 254){
    notifyStatus.textContent = 'That doesn’t look like a valid email address.';
    notifyStatus.className = 'form-status notify-status err';
    return;
  }

  const submitBtn = document.getElementById('notify-submit');
  submitBtn.disabled = true;
  notifyStatus.textContent = 'Signing you up…';
  notifyStatus.className = 'form-status notify-status';
  try{
    // The doc id doubles as this subscriber's unsubscribe token (see
    // firestore.rules: get-by-id is open, listing the collection is not,
    // so this only works if you already have the id -- same pattern as a
    // mailed one-click unsubscribe link).
    const token = crypto.randomUUID ? crypto.randomUUID() : ('sub-' + Math.random().toString(36).slice(2) + Date.now().toString(36));
    await setDoc(doc(firestore, 'subscribers', token), { email, subscribedAt: Date.now() });
    notifyForm.reset();
    notifyStatus.textContent = 'You’re in — watch your inbox.';
    notifyStatus.className = 'form-status notify-status ok';
  } catch(e){
    console.error('notify signup failed', e);
    notifyStatus.textContent = 'Couldn’t sign you up — please try again.';
    notifyStatus.className = 'form-status notify-status err';
  } finally{
    submitBtn.disabled = false;
  }
});

// A mailed unsubscribe link points back here as #unsubscribe=<token>.
// Only say "unsubscribed" once the delete has actually gone through.
async function checkUnsubscribeHash(){
  const hash = location.hash;
  const m = /^#unsubscribe=(.+)$/.exec(hash);
  if (!m) return;
  document.getElementById('notify').scrollIntoView({ behavior: 'smooth', block: 'start' });
  notifyStatus.textContent = 'Unsubscribing…';
  notifyStatus.className = 'form-status notify-status';
  try{
    await deleteDoc(doc(firestore, 'subscribers', decodeURIComponent(m[1])));
    if (location.hash === hash) history.replaceState(null, '', location.pathname + location.search);
    notifyStatus.textContent = '';
    document.getElementById('notify-signup').hidden = true;
    document.getElementById('notify-unsubscribed').hidden = false;
  } catch(e){
    // The link stays in the address bar so a reload tries again.
    console.error('unsubscribe failed', e);
    notifyStatus.textContent = 'Couldn’t unsubscribe you — reload this page to try again.';
    notifyStatus.className = 'form-status notify-status err';
  }
}
checkUnsubscribeHash();
window.addEventListener('hashchange', checkUnsubscribeHash);

// ---- manage links ----
// The confirmation email links to #manage=<token>. The fragment never
// reaches a server (not GitHub Pages, not a Referer header); the page hands
// it to the getManageAccess function to check, then drops it from the URL.
async function checkManageHash(){
  const m = /^#manage=(.+)$/.exec(location.hash);
  if (!m) return;
  const token = decodeURIComponent(m[1]);
  history.replaceState(null, '', location.pathname + location.search + '#board');
  showManageBanner('Checking your edit link…');
  document.getElementById('board').scrollIntoView({ behavior: 'instant', block: 'start' });
  try{
    const { eventId, pending } = await callFn('getManageAccess', { token });
    manageTokens[eventId] = token;
    if (pending) ownPending[eventId] = { ...pending, id: eventId };
    uiState[eventId] = { open: true, error: null };
    pendingFocusId = eventId;
    const known = hostVersion(eventId);
    if (known && known.date < todayISO()){
      showManageBanner('That event’s date has passed, so it’s no longer on the board.', true);
      pendingFocusId = null;
    } else {
      showManageBanner('You’re editing your event — make changes below, or cancel it.');
    }
    renderEvents();
  } catch(err){
    console.error('manage link check failed', err);
    showManageBanner(friendlyError(err, 'Couldn’t open that edit link — please try again.'), true);
  }
}
checkManageHash();
checkEventHash();
window.addEventListener('hashchange', checkEventHash);
window.addEventListener('hashchange', checkManageHash);

const resendForm = document.getElementById('resend-form');
const resendStatus = document.getElementById('resend-status');
resendForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const email = document.getElementById('resend-email').value.trim();
  if (!EMAIL_RE.test(email)){
    resendStatus.textContent = 'That doesn’t look like a valid email address.';
    resendStatus.className = 'form-status err';
    return;
  }
  const btn = document.getElementById('resend-submit');
  btn.disabled = true;
  resendStatus.textContent = 'Sending…';
  resendStatus.className = 'form-status';
  try{
    await callFn('resendManageLinks', { email });
    resendForm.reset();
    resendStatus.textContent = 'If that email has upcoming events, a new link is on its way.';
    resendStatus.className = 'form-status ok';
  } catch(err){
    console.error('resend failed', err);
    resendStatus.textContent = friendlyError(err, 'Couldn’t send that — please try again.');
    resendStatus.className = 'form-status err';
  } finally{
    btn.disabled = false;
  }
});

// ---- admin panel ----
// No visible control for this on purpose -- opened only by visiting the page
// with #admin in the URL (e.g. bookmark the-monthly-table/#admin). Hiding it
// protects nothing; the Cloud Functions check the passphrase on every request.
const adminOverlay = document.getElementById('admin-overlay');
document.getElementById('admin-close').addEventListener('click', closeAdmin);
adminOverlay.addEventListener('click', ev => { if (ev.target === adminOverlay) closeAdmin(); });
function closeAdmin(){
  adminOverlay.hidden = true;
  if (location.hash === '#admin') history.replaceState(null, '', location.pathname + location.search);
}
function checkAdminHash(){
  if (location.hash !== '#admin') return;
  adminOverlay.hidden = false;
  const pass = document.getElementById('admin-pass');
  if (!adminUnlocked && pass) pass.focus();
  // Reopened after a while: someone may have sent something in since.
  if (adminUnlocked) loadPending().catch(showAdminError);
}
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && !adminOverlay.hidden) closeAdmin();
});
checkAdminHash();
window.addEventListener('hashchange', checkAdminHash);

document.getElementById('admin-gate').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const val = document.getElementById('admin-pass').value;
  const errEl = document.getElementById('admin-error');
  const btn = document.getElementById('admin-unlock');
  errEl.textContent = '';
  btn.disabled = true;
  // The passphrase rides along with every admin request; the server is the
  // only thing that checks it, so there's nothing here to unlock by hand.
  adminPassphrase = val;
  try{
    await loadPending();
    adminUnlocked = true;
    document.getElementById('admin-gate').hidden = true;
    document.getElementById('admin-list').hidden = false;
    renderAdminList();
    focusAdminHeading();
  } catch(err){
    console.error('admin unlock failed', err);
    adminPassphrase = '';
    errEl.textContent = friendlyError(err, 'Couldn’t check that — try again.');
  } finally{
    btn.disabled = false;
  }
});

async function loadPending(){
  const { pending } = await callFn('adminListPending', { passphrase: adminPassphrase });
  adminPending = pending;
  if (adminUnlocked) renderAdminList();
}
function showAdminError(err){
  console.error('admin action failed', err);
  document.getElementById('admin-remove-error').textContent = friendlyError(err, 'That didn’t work — try again.');
}
function focusAdminHeading(){
  const h = document.getElementById('admin-pending-title');
  if (h) h.focus();
}

function pendingRowHTML(p){
  const e = p.event;
  const live = p.kind === 'edit' ? allEvents.find(x => x.id === p.id) : null;
  const shown = shownValue;
  // For an edit, only what changed; for a new event, everything filled in.
  const rows = REVIEW_FIELDS
    .filter(([k]) => live ? shown(live[k]) !== shown(e[k]) : k !== 'title' && shown(e[k]))
    .map(([k, label]) => `<div><dt>${label}</dt><dd>${live ? `<del>${escapeHtml(shown(live[k])) || '(blank)'}</del> <ins>${escapeHtml(shown(e[k])) || '(blank)'}</ins>` : escapeHtml(shown(e[k]))}</dd></div>`)
    .join('');
  return `
    <li class="pending-row">
      <div><strong>${escapeHtml(live ? live.title : e.title)}</strong> <span class="meta">${p.kind === 'edit' ? 'Edit' : 'New event'}${p.hostEmail ? ' from ' + escapeHtml(p.hostEmail) : ''}</span></div>
      ${p.photoUrl ? `<img src="${escapeHtml(p.photoUrl)}" alt="Photo sent with ${escapeHtml(e.title)}">` : ''}
      <dl>${rows || '<div><dd>Nothing changed.</dd></div>'}</dl>
      <div class="manage-actions">
        <button type="button" class="btn" data-review="approve" data-id="${escapeHtml(p.id)}" aria-label="Approve ${escapeHtml(e.title)}" ${p.busy ? 'disabled' : ''}>${p.busy === 'approve' ? 'Approving…' : 'Approve'}</button>
        <button type="button" class="btn subtle" data-review="decline" data-id="${escapeHtml(p.id)}" aria-label="Decline ${escapeHtml(e.title)}" ${p.busy ? 'disabled' : ''}>${p.busy === 'decline' ? 'Declining…' : 'Decline'}</button>
      </div>
    </li>`;
}
async function handleReview(id, approve){
  const p = adminPending.find(x => x.id === id);
  if (!p || p.busy) return;
  const errEl = document.getElementById('admin-remove-error');
  errEl.textContent = '';
  p.busy = approve ? 'approve' : 'decline';
  renderAdminList();
  try{
    const res = await callFn('adminReviewEvent', { passphrase: adminPassphrase, eventId: id, rev: p.rev, approve });
    adminPending = adminPending.filter(x => x.id !== id);
    if (res && res.emailSent === false) errEl.textContent = 'Approved, but the email telling the host didn’t send.';
  } catch(err){
    showAdminError(err);
    p.busy = null;
    // Most likely the host changed or cancelled it: show what's there now.
    await loadPending().catch(() => {});
  }
  renderAdminList();
  focusAdminHeading();
}

function renderAdminList(){
  const el = document.getElementById('admin-list');
  if (!el) return;
  // The board updating behind the panel rebuilds this list; keep keyboard focus.
  const active = el.contains(document.activeElement) ? document.activeElement : null;
  const focused = active && { id: active.id, review: active.dataset.review, event: active.dataset.id || active.dataset.adminRemove };
  const sorted = [...allEvents].sort((a,b) => b.date.localeCompare(a.date));
  const waiting = adminPending.length
    ? `<ul class="pending-list">${adminPending.map(pendingRowHTML).join('')}</ul>`
    : '<p class="form-note">Nothing is waiting.</p>';
  const listed = sorted.length === 0 ? '<p class="form-note">No listings yet.</p>' : sorted.map(e => `
    <div class="admin-row">
      <div>
        <div><strong>${escapeHtml(e.title)}</strong></div>
        <div class="meta">${escapeHtml(e.date)} · ${escapeHtml(e.category || '')} · hosted by ${escapeHtml(e.hostName || '—')}${e.hostContact ? ' · ' + escapeHtml(e.hostContact) : ''}</div>
      </div>
      <button type="button" class="admin-remove" data-admin-remove="${e.id}" aria-label="Remove ${escapeHtml(e.title)}">Remove</button>
    </div>`).join('');
  el.innerHTML = `
    <h4 id="admin-pending-title" tabindex="-1">Waiting for approval (${adminPending.length})</h4>
    ${waiting}
    <h4>On the board</h4>
    ${listed}`;
  if (focused){
    const again = focused.id ? document.getElementById(focused.id) : [...el.querySelectorAll('button')].find(b =>
      b.dataset.review === focused.review && (b.dataset.id || b.dataset.adminRemove) === focused.event);
    if (again) again.focus({ preventScroll: true });
  }
  el.querySelectorAll('[data-review]').forEach(b => {
    b.addEventListener('click', () => handleReview(b.dataset.id, b.dataset.review === 'approve'));
  });
  el.querySelectorAll('[data-admin-remove]').forEach(b => {
    b.addEventListener('click', async () => {
      const id = b.dataset.adminRemove;
      b.disabled = true;
      b.textContent = 'Removing…';
      document.getElementById('admin-remove-error').textContent = '';
      try{
        await callFn('adminRemoveEvent', { passphrase: adminPassphrase, eventId: id });
        allEvents = allEvents.filter(e => e.id !== id);
        renderAdminList();
        renderEvents();
      } catch(err){
        console.error('admin remove failed', err);
        b.disabled = false;
        b.textContent = 'Retry';
        document.getElementById('admin-remove-error').textContent = friendlyError(err, 'Couldn’t remove that — try again.');
      }
    });
  });
}
